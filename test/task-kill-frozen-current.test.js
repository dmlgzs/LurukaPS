import test from 'node:test'
import assert from 'node:assert/strict'
import { story600004Fixture, sceneBoss } from './story-600004-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { committedPlayer } from './helpers/committed-player.js'
import { mutableTaskEvents } from '../src/task-event-state.js'
import { recoverInitialDungeonKills } from '../src/task-kills.js'
import { readDraftField } from '../src/query-draft.js'

test('10705 final hit detaches the v5 task receipt map, counts once and rolls back HP and progress on codec failure', () => {
    const f = story600004Fixture('task-kill-frozen-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const def = enemyDefinition(f.tables, s, sceneBoss)
            s.combat.entities[sceneBoss] = { ...def, uuid: sceneBoss, hp: 26, alive_state: 0 }
        })
        const hero = f.state().player.heros_info.heros[0].guid,
            request = {
                base_time: '1800000000001',
                uint64_dic: [hero, sceneBoss],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -26, dmg_inc_id: 1 } }],
            },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        const id = f.protocol.byName.get('CSProtoBattleInfoReduce').id,
            handler = f.game.handlers.get(id)
        let checkedBorrow = false
        f.game.handlers.set(id, (c, r) => {
            if (!checkedBorrow) {
                assert(
                    !Object.isExtensible(readDraftField(c.state, 'taskEvents')),
                    'reproduce the immutable production combat view',
                )
                checkedBorrow = true
            }
            return handler(c, r)
        })
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoObjBattleInfoSync').rsp) throw Error('frozen-kill-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', request), /frozen-kill-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        f.call('BattleInfoReduce', request)
        assert.equal(f.state().combat.entities[sceneBoss].hp, 0)
        assert.equal(f.progress(), 1)
        assert.equal(f.state().taskEvents['600004:0:2:0'], 1)
        f.call('BattleInfoReduce', request)
        assert.equal(f.progress(), 1)
        f.store.flushPending()
        assert.equal(committedPlayer(f.store, f.session.id).persisted.taskEvents['600004:1:2:0'], 1)
    } finally {
        f.store.close()
    }
})

test('the opening dungeon kill before 9861 credits the actual spawn once without repeating rewards', (t) => {
    const f = story600004Fixture('early-guided-kill')
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks.find((task) => task.task_id === 600004).nodes[0].client_before = false
        s.combat.entities[sceneBoss].hp = 26
    })
    const hero = f.state().player.heros_info.heros[0].guid
    f.call('BattleInfoReduce', {
        base_time: '1800000000001',
        uint64_dic: [hero, sceneBoss],
        battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -26, dmg_inc_id: 1 } }],
    })
    assert.equal(f.state().combat.entities[sceneBoss].hp, 0)
    assert.equal(f.progress(), 0)
    const saved = structuredClone(f.state())
    saved.tasks.find((task) => task.task_id === 600004).nodes[0].client_before = true
    const enemy = saved.combat.entities[sceneBoss]
    enemy.updated_at--
    recoverInitialDungeonKills(f.tables, saved)
    assert.equal(saved.taskEvents['600004:1:2:0'], undefined)
    enemy.updated_at++
    enemy.object_id++
    recoverInitialDungeonKills(f.tables, saved)
    assert.equal(saved.taskEvents['600004:1:2:0'], undefined)
    enemy.object_id--
    recoverInitialDungeonKills(f.tables, saved)
    assert.equal(saved.taskEvents['600004:1:2:0'], 1)
    const before = f.state().dailyActive?.eliteDefeatsOrCaptures
    const req = { task_id: 600004, node_id: 2 }
    const packets = f.call('TaskClientBefore', req)
    const sync = packets
        .slice(
            0,
            packets.findIndex((p) => p.id === 9861),
        )
        .filter((p) => p.id === 9853)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9853).rsp, p.payload).tasks)
        .find((row) => row.task_id === 600004)
    assert.deepEqual(sync.nodes[0].node_values, [1])
    f.call('TaskClientBefore', req)
    f.call('TaskClientCondAfter', { ...req, indexes: [0] })
    assert.equal(f.progress(), 1)
    assert.equal(f.state().dailyActive?.eliteDefeatsOrCaptures, before)
})

test('task event writers reuse one private map and never write through a frozen published directory', () => {
    const published = Object.freeze({ '600004:0:2:0': 1 }),
        state = { taskEvents: published }
    const map = mutableTaskEvents(state)
    map['600004:1:2:0'] = 1
    assert.equal(mutableTaskEvents(state), map)
    map['600004:1:2:0'] = 2
    assert.deepEqual(published, { '600004:0:2:0': 1 })
    assert.equal(state.taskEvents['600004:1:2:0'], 2)
})
