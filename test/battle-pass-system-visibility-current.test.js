import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { battlePassTaskSnapshot, recordBattlePassProgress, notifyBattlePassTasks } from '../src/battle-pass-tasks.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration(),
    tables = new Tables(config.tables),
    now = 1800000000,
    task = tables.find('battle_pass_task', 1001207)
function fixture(legacy) {
    const store = new Store(':memory:'),
        protocol = new Protocol(config.base),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = {},
        account = 'battle-pass-visibility-current-' + legacy
    store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        if (legacy) delete state.starterProfile
        return state
    })
    let seq = 1
    const call = (name, request) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, request) })
    }
    const initial = call('EnterGame', { open_id: account }),
        state = () => store.load(session.id).state
    const decode = (packets, name) => {
        const e = protocol.byName.get(name),
            packet = packets.find((p) => p.id === e.id)
        assert(packet, name)
        return protocol.decode(e.rsp, packet.payload)
    }
    return { store, protocol, game, session, initial, call, state, decode }
}
const row = (state) => battlePassTaskSnapshot(tables, state, now).week_task.find((r) => r.task_id === task.id)

test('current12042 uses permanent system status for battle-pass visibility, event admission and cached publication before one real XP claim', () => {
    const legacy = fixture(true),
        normal = fixture(false)
    try {
        assert.equal(task.showCondition, '12042#1010')
        assert.equal(task.condition, '15071|0|3')
        assert.equal(preparedSystemAccess(tables, legacy.state(), 1010), true)
        assert(!(legacy.state().taskRecords ?? []).some((r) => r.task_id === 206047 && r.count > 0))
        assert(legacy.decode(legacy.initial, 'SCProtoBattlePassSync').info.week_task.some((r) => r.task_id === task.id))
        assert.equal(row(legacy.state()).curr_count, 0)
        assert.equal(preparedSystemAccess(tables, normal.state(), 1010), false)
        assert.equal(row(normal.state()), undefined)
        const locked = normal.store.load(normal.session.id)
        assert.throws(
            () => normal.call('BattlePassGetTaskReward', { task_id: task.id }),
            (e) => e.code === ErrorCode.BattlePassTaskNotFound,
        )
        assert.deepEqual(normal.store.load(normal.session.id), locked)

        // A leaf-event fixture, not a simulated duel victory. A closed system
        // must not count it; an authority-only visibility change must invalidate
        // the source cache even with no remaining source-task node.
        const state = structuredClone(normal.state()),
            sent = [],
            context = { tables, state, now, pushBefore: (name, data) => sent.push({ name, data }) }
        assert.equal(recordBattlePassProgress(tables, state, 15071, 1, now), false)
        notifyBattlePassTasks(context)
        sent.length = 0
        state.tasks = [{ task_id: 206047, finish_nodes: [3], nodes: [] }]
        normal.game.systemUnlocks.prepare(state)
        state.tasks = []
        assert.equal(preparedSystemAccess(tables, state, 1010), true)
        notifyBattlePassTasks(context)
        assert.equal(sent.length, 1)
        assert(sent[0].data.one_task.some((r) => r.task_id === task.id && r.curr_count === 0))
        notifyBattlePassTasks(context)
        assert.equal(sent.length, 1, 'stable status does not republish the task list')

        legacy.store.transact(legacy.session.id, 0, (saved) => {
            assert.equal(recordBattlePassProgress(tables, saved, 15071, task.param, now), true)
        })
        assert.equal(row(legacy.state()).state, 1)
        const before = legacy.store.load(legacy.session.id),
            encode = legacy.protocol.encode.bind(legacy.protocol),
            schema = legacy.protocol.byName.get('CSProtoBattlePassGetTaskReward').rsp
        try {
            legacy.protocol.encode = (name, value) => {
                if (name === schema && value.rewards?.length) throw Error('battle-pass visibility XP codec')
                return encode(name, value)
            }
            assert.throws(
                () => legacy.call('BattlePassGetTaskReward', { task_id: task.id }),
                /battle-pass visibility XP codec/,
            )
            assert.deepEqual(legacy.store.load(legacy.session.id), before)
        } finally {
            legacy.protocol.encode = encode
        }
        const packets = legacy.call('BattlePassGetTaskReward', { task_id: task.id }),
            rewards = legacy.decode(packets, 'CSProtoBattlePassGetTaskReward').rewards
        assert.equal(rewards.find((r) => r.itemid === 50).itemnum, Number(task.exp.split('#')[2]))
        assert.equal(row(legacy.state()).state, 2)
        const claimed = legacy.state().battlePass
        assert.deepEqual(
            legacy.decode(
                legacy.call('BattlePassGetTaskReward', { task_id: task.id }),
                'CSProtoBattlePassGetTaskReward',
            ).rewards,
            [],
        )
        assert.deepEqual(legacy.state().battlePass, claimed)
        assert.deepEqual(legacy.state().systemUnlockProgress, before.state.systemUnlockProgress)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})
