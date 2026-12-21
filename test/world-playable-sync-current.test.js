import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { worldSync } from '../src/handlers/world.js'
import { homeMapId } from '../src/home-dorm.js'

test('home exit publishes destination playable finishes before rebuilding its scene', () => {
    const f = petModelFixture('world-playable-return-sync')
    try {
        const point = f.tables.find('world_borthpos', 10045)
        assert(point)
        const play = f.tables.find('playable', 12035)
        assert(play)
        assert(
            f.tables
                .get('worldmap_' + point.cityId)
                .some(
                    (row) =>
                        row.expandId === play.id && f.tables.find('world_spawner', row.spawnerId)?.objectType === 101,
                ),
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.playableFinishes = {
                [play.id]: { play_id: play.id, map_id: point.cityId, score: 3, reward_info: 2 },
                2: { play_id: 2, map_id: homeMapId(f.tables), score: 1, reward_info: 0 },
            }
            state.worldHistory = [f.tables.position(point)]
            state.world.map_id = homeMapId(f.tables)
        })
        const before = structuredClone(f.state().playableFinishes)
        const packets = f.call('WorldQuitHome')
        const name = (packet) => f.protocol.byId.get(packet.id).name
        const syncIndex = packets.findIndex((packet) => name(packet) === 'CSProtoPlayableSync')
        const mapIndex = packets.findIndex((packet) => name(packet) === 'CSProtoWorldMapSync')
        assert(syncIndex >= 0 && syncIndex < mapIndex)
        const sync = f.protocol.decode(f.protocol.byName.get('CSProtoPlayableSync').rsp, packets[syncIndex].payload)
        assert.equal(sync.all_sync, true)
        assert.deepEqual(sync.finish_plays, [play.id])
        assert.deepEqual(sync.finish, [{ play_id: play.id, score: 3, reward_info: 2 }])
        assert.deepEqual(f.state().playableFinishes, before)

        // A deferred full rebuild also reads the destination at publication;
        // ordinary status/pose deltas must not reset the client's playable cache.
        const state = f.state(),
            sent = []
        const c = {
            tables: f.tables,
            state,
            id: f.session.id,
            now: 1800000000,
            push: (name, data) => sent.push({ name, data }),
        }
        worldSync(c, {}, 19, false)
        assert(!sent.some((packet) => packet.name === 'CSProtoPlayableSync'))
        sent.length = 0
        const publish = worldSync(c, {}, 49, false, { deferPublish: true })
        assert(!sent.some((packet) => packet.name === 'CSProtoPlayableSync'))
        publish()
        const deferredIndex = sent.findIndex((packet) => packet.name === 'CSProtoPlayableSync')
        assert(deferredIndex >= 0 && deferredIndex < sent.findIndex((packet) => packet.name === 'CSProtoWorldMapSync'))
        assert.equal(sent.find((packet) => packet.name === 'CSProtoWorldMapSync').data.cmd, 49)
    } finally {
        f.store.close()
    }
})
