import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { Protocol } from '../src/protocol.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration(),
    tables = new Tables(config.tables)
function fixture(legacy) {
    const store = new Store(':memory:'),
        protocol = new Protocol(config.base),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        account = 'abyss-permanent-current-' + legacy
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
    const initial = call('EnterGame', { open_id: account })
    store.transact(session.id, 0, (state) => {
        // Entry-only checkpoint; no predecessor victory, original unlock task,
        // source marker or prepared permanent ledger is manufactured here.
        state.tasks = []
        state.taskRecords ??= []
        Object.assign(state.world, tables.position(tables.find('world_borthpos', 20005)))
    })
    const state = () => store.load(session.id).state,
        hero = state().player.heros_info.heros[0],
        level = tables.find('abbys_level', 10001),
        request = {
            mode: level.mode,
            abyss_level: level.id,
            challenge_list: [
                {
                    dungeon_id: Number(level.dungeonId),
                    control: hero.guid,
                    heros: [0, 1, 2].map((index) => ({
                        index,
                        hero: { hero_guid: index === 0 ? hero.guid : '0', pet_guid: '0' },
                    })),
                },
            ],
        }
    return { store, protocol, session, call, initial, state, request }
}

test('current UI-open1700 admits a real first challenge without re-earning its source task and retains locked-account and level gates', () => {
    const legacy = fixture(true),
        normal = fixture(false)
    try {
        const sourceTask = Number(tables.find('system_unlock', 1700).unlockCondi.split('#')[1])
        assert.equal(preparedSystemAccess(tables, legacy.state(), 1700), true)
        assert(!legacy.state().taskRecords.some((r) => r.task_id === sourceTask && r.count > 0))
        const enter = legacy.initial.find((p) => p.id === legacy.protocol.byName.get('CSProtoEnterGame').id)
        assert(
            !legacy.protocol
                .decode(legacy.protocol.byName.get('CSProtoEnterGame').rsp, enter.payload)
                .data.basic_info.lock_system.includes(1700),
        )
        const before = legacy.store.load(legacy.session.id)
        assert.throws(
            () => legacy.call('AbyssChallenge', { ...legacy.request, abyss_level: 10002 }),
            (e) => e.code === ErrorCode.AbyssLevelNotOpen,
        )
        assert.deepEqual(legacy.store.load(legacy.session.id), before)
        const encode = legacy.protocol.encode.bind(legacy.protocol),
            schema = legacy.protocol.byName.get('CSProtoWorldMapSync').rsp
        try {
            legacy.protocol.encode = (type, value) => {
                if (type === schema) throw Error('abyss permanent gate codec')
                return encode(type, value)
            }
            assert.throws(() => legacy.call('AbyssChallenge', legacy.request), /abyss permanent gate codec/)
            assert.deepEqual(legacy.store.load(legacy.session.id), before)
        } finally {
            legacy.protocol.encode = encode
        }
        const packets = legacy.call('AbyssChallenge', legacy.request),
            after = legacy.state()
        assert.equal(after.abyssRun.phase, 'ready')
        assert.equal(after.abyssRun.level_id, 10001)
        assert.equal(after.abyssRun.dungeon_id, 34760)
        assert(packets.some((p) => p.id === legacy.protocol.byName.get('SCProtoAbyssDungeonInfoSync').id))
        assert.deepEqual(after.taskRecords, before.state.taskRecords)
        assert.deepEqual(after.systemUnlockProgress, before.state.systemUnlockProgress)
        assert.equal(after.abyss.modes[1].levels[10001].passed, false)
        assert.equal(after.abyss.modes[1].levels[10001].star_num, 0)
        assert.equal(preparedSystemAccess(tables, normal.state(), 1700), false)
        const locked = normal.store.load(normal.session.id)
        assert.throws(
            () => normal.call('AbyssChallenge', normal.request),
            (e) => e.code === ErrorCode.AbyssSysLock,
        )
        assert.deepEqual(normal.store.load(normal.session.id), locked)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})
