import test from 'node:test'
import assert from 'node:assert/strict'
import { worldDifficultyFixture } from './world-difficulty-fixture.js'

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
