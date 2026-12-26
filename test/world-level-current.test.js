import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { publishWorldLevelUnlock, selectedWorldLevel, taskWorldLevel, worldLevelLogin } from '../src/world-level.js'

test('9114 sends 9115 before ACK, preserves map choices and rolls back failed changes', () => {
    const f = petModelFixture('world-level-current')
    const { protocol, store, session, tables } = f
    const sync = protocol.byName.get('CSProtoWorldMapLevelSync')
    const read = (packets, response) => {
        const index = packets.findIndex((p) => p.id === 9115)
        assert(index >= 0 && index < packets.findIndex((p) => p.id === response))
        return protocol.decode(sync.rsp, packets[index].payload)
    }
    const set = (u32) => f.call('WorldMapSetLevel', { u32 })
    const rejects = (u32, code) => {
        const before = f.state().globalWorldLevel
        assert.throws(
            () => set(u32),
            (err) => err.code === code,
        )
        assert.deepEqual(f.state().globalWorldLevel, before)
    }
    let now = f.game.clock()
    f.game.clock = () => now
    try {
        assert.deepEqual(read(f.entryPackets, 5001), { cur_level: 1, free_set: 0, set_time: 0 })
        const localMaps = f.state().worldDifficulties
        assert.equal(taskWorldLevel(tables, f.state()), 2)
        rejects(1, ErrorCode.WorldDifficultyLevelSame)
        rejects(3, ErrorCode.WorldDifficultyNotEnough)
        rejects(99, ErrorCode.WorldDifficultyLevelNotExist)
        store.transact(session.id, 0, (s) => {
            s.combat = {
                map_id: s.world.map_id,
                entities: {},
                hatred: { players: { [session.id]: { id: session.id, target_obj_ids: ['123'] } } },
            }
        })
        rejects(2, ErrorCode.PlayerInFight)
        store.transact(session.id, 0, (s) => {
            delete s.combat
            s.world.transform = {
                guid: String((17n << 56n) | (0x400001n << 32n) | BigInt(session.id)),
                map_id: s.world.map_id,
                use_server_hp: false,
                mode_key: 'local:' + s.world.map_id,
            }
        })
        rejects(2, ErrorCode.FailPlayerStatus)
        store.transact(session.id, 0, (s) => {
            delete s.world.transform
        })
        const encode = protocol.encode
        protocol.encode = function (schema, ...args) {
            if (schema === sync.rsp) throw Error('9115 encoding failure')
            return encode.call(this, schema, ...args)
        }
        try {
            assert.throws(() => set(2), /9115 encoding failure/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(selectedWorldLevel(tables, f.state()), 1)
        const paid = read(set(2), 9114)
        assert.deepEqual(paid, { cur_level: 2, free_set: 0, set_time: now })
        assert.equal(selectedWorldLevel(tables, f.state()), 2)
        assert.deepEqual(f.state().worldDifficulties, localMaps)
        now += Number(tables.get('game').find((r) => r.title === 'WORLD_DIFFICULT_CD').value) * 60
        rejects(1, ErrorCode.WorldDifficultyChangeCD)
        now++
        assert.equal(read(set(1), 9114).set_time, now)
        const reentry = f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(read(reentry, 5001), { cur_level: 1, free_set: 0, set_time: now })
    } finally {
        store.close()
    }
})

test('9114 free switch consumes one new maximum, preserves existing cooldown and does not backfill old maxima', () => {
    const f = petModelFixture('world-level-allowance')
    try {
        const now = f.game.clock(),
            notifications = []
        const gates = f.tables
            .get('world_difficulty')
            .filter((row) => row.taskId)
            .slice(0, 2)
            .map((row) => row.taskId)
        // Simulate a future batch completing both configured gates. No live task or account data changes.
        f.store.transact(f.session.id, 0, (state) => {
            state.globalWorldLevel.set_time = now
            state.taskRecords = gates.map((task_id) => ({ task_id, count: 1, time: now }))
            const c = { state, tables: f.tables, pushBefore: (name, value) => notifications.push([name, value]) }
            publishWorldLevelUnlock(c, gates)
            publishWorldLevelUnlock(c, gates)
        })
        assert.deepEqual(notifications, [['CSProtoWorldMapLevelSync', { cur_level: 1, free_set: 1, set_time: now }]])
        f.call('WorldMapSetLevel', { u32: 2 })
        assert.equal(f.state().globalWorldLevel.free_set, 0)
        assert.equal(f.state().globalWorldLevel.set_time, now)
        assert.throws(
            () => f.call('WorldMapSetLevel', { u32: 1 }),
            (e) => e.code === ErrorCode.WorldDifficultyChangeCD,
        )
        const legacy = { taskRecords: f.state().taskRecords, world: { difficulty: 2 } }
        assert.deepEqual(worldLevelLogin(f.tables, legacy), { cur_level: 1, free_set: 0, set_time: 0 })
        assert.equal(legacy.globalWorldLevel.max_seen, 4)
    } finally {
        f.store.close()
    }
})
