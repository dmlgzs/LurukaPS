import test from 'node:test'
import assert from 'node:assert/strict'
import { worldDifficultyFixture } from './world-difficulty-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('11401 protects combat but admits a first highest unlocked upgrade independently per map', () => {
    const f = worldDifficultyFixture('difficulty-battle-upgrade')
    try {
        const set = (difficulty, map_id = 100) => f.call('WorldDifficultySwitch', { map_id, difficulty })
        const enemy = ((3n << 56n) | 12345n).toString()
        const enter = () =>
            f.call('ObjHatredIncSync', {
                inc: true,
                info: { id: enemy, target_obj_ids: [], player_obj_ids: [f.session.id] },
            })
        const blocked = { code: ErrorCode.PlayerInFight, message: f.tables.find('fight_prohibit', 1024).words }
        f.unlock(100, 1)
        f.unlock(100, 2)
        f.unlock(100, 3)
        enter()
        const before = structuredClone(f.state().worldDifficulties)
        assert.throws(() => set(4), { code: ErrorCode.WorldDifficultyNotEnough })
        assert.throws(() => set(2), blocked)
        assert.deepEqual(f.state().worldDifficulties, before)
        f.call('WorldDifficultyRedPointSet', { u32s: [100, 3, 1] })
        const packets = set(3)
        assert(
            packets.findIndex((p) => p.id === 11400) >= 0 &&
                packets.findIndex((p) => p.id === 11400) < packets.findIndex((p) => p.id === 11401),
        )
        assert.throws(() => set(1), blocked)
        set(3, 101)
        f.call('HatredResetToHomeSync', { obj_id: enemy })
        set(1)
        assert.deepEqual(f.state().worldDifficulties[100].selectedLevels, [1, 3])
        enter()
        assert.throws(() => set(3), blocked)
        assert.equal(f.state().worldDifficulties[100].difficulty, 1)
        assert.equal(f.state().worldDifficulties[101].difficulty, 3)
    } finally {
        f.store.close()
    }
})

test('current map-difficulty full sync clears stale client rows while partial sync retains other maps', () => {
    const f = worldDifficultyFixture('solo-current-difficulty-snapshot')
    // Mirror current worldMapLvAction.rsp_syncWorldMapLevel: type0 creates
    // itemDic before iterating; type1 only inserts or updates supplied maps.
    let cache = new Map([[999999, { map_id: 999999, difficulty: 9 }]])
    const consume = (packets) => {
        const syncs = packets.filter((packet) => packet.id === 11400)
        assert.equal(syncs.length, 1)
        const data = f.protocol.decode('SCWorldDifficultyInfoSync', syncs[0].payload)
        if (data.send_type === 0) cache = new Map()
        for (const row of data.infos) cache.set(row.map_id, row)
        return data
    }
    try {
        const full = consume(f.entryPackets)
        assert.equal(full.send_type, 0, 'Login supplies an authoritative complete catalogue')
        assert.deepEqual([...cache.keys()].sort(), [100, 101])
        const remote = structuredClone(cache.get(101)),
            packets = f.call('WorldDifficultyRedPointSet', { u32s: [100, 1, 1] }),
            partial = consume(packets)
        assert.equal(partial.send_type, 1)
        assert.deepEqual(
            partial.infos.map((row) => row.map_id),
            [100],
        )
        assert.deepEqual(cache.get(101), remote, 'A one-map update must not reset another map')
        assert.deepEqual(cache.get(100).redpoints_info, [{ difficulty: 1, redpoint: true }])
        assert(packets.findIndex((packet) => packet.id === 11400) < packets.findIndex((packet) => packet.id === 11402))
        cache.set(999999, { map_id: 999999, difficulty: 9 })
        const entry = f.protocol.byName.get('CSProtoEnterGame')
        consume(
            f.game.dispatch(
                {},
                {
                    id: entry.id,
                    seq: 1,
                    payload: f.protocol.encode(entry.req, { open_id: 'solo-current-difficulty-snapshot' }),
                },
            ),
        )
        assert(!cache.has(999999), 'Re-entry replaces obsolete cached rows too')
        assert.deepEqual(cache.get(100).redpoints_info, [{ difficulty: 1, redpoint: true }])
    } finally {
        f.store.close()
    }
})
