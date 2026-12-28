import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { currentPlayableCampaignRoute } from '../src/campaign-playable-current-route.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'

test('current10074 opening cleanup keeps its deleted prop hidden across sync retries and an old undated scene checkpoint', () => {
    const f = petModelFixture('campaign-prop-expiry-current'),
        dungeon = f.tables.find('dungeon', 10074),
        route = currentPlayableCampaignRoute(f.tables, dungeon),
        map = route.scene_ids[0],
        removed = f.tables.get('worldmap_' + map).filter((row) => String(row.commonTag) === String(route.delete_tag)),
        mapEntry = f.protocol.byName.get('CSProtoWorldMapSync'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        packet = f.game.packet,
        check = (obj) => {
            assert.equal(obj.active, false)
            assert.equal(
                (obj.next_time ?? 0) + 10 > (obj.time ?? 0),
                false,
                'deleted prop must not enter the native expiry queue',
            )
            assert.equal(obj.next_time, 0)
        }
    try {
        assert.equal(map, 6226)
        assert.equal(removed.length, 1)
        assert.equal(f.tables.find('world_spawner', removed[0].spawnerId).objectType, 13)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted admission checkpoint derived from the actual current
            // route; no opening-story receipt or completed challenge is seeded.
            s.tasks = []
            s.world.map_id = map
            s.storyCampaign = {
                dungeon_id: dungeon.id,
                group_id: dungeon.groupId,
                difficulty: dungeon.dungeonGroupOrder,
                instance_id: 71,
                map_id: map,
                scenes: route.scene_ids,
                completed_scenes: [],
                task_ids: [],
                stage_conditions: true,
                stage_index: 0,
                status: 2,
                start_time: 1800000000,
                local_playable_condition: route.local_condition,
                playable_ids: route.playable_ids,
                playable_successes: {},
                next_playable_attempt: 0,
                opening_story: route.opening_stories[0],
                ending_story: route.ending_story,
                opening_delete_tag: route.delete_tag,
            }
            ensureStoryCampaignScene(f.tables, s, 1800000000)
        })
        f.game.clock = () => 1800000020
        const request = { key: 1004, args: [route.opening_stories[0], 1] },
            before = f.state()
        let intercepted = false
        f.game.packet = function (id, ...args) {
            if (id === mapEntry.id || id === mapEntry.name) {
                intercepted = true
                throw new Error('campaign prop cleanup encoding failed')
            }
            return packet.call(this, id, ...args)
        }
        assert.throws(() => f.call('ClientBehaviourRecord', request), /campaign prop cleanup encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const frames = f.call('ClientBehaviourRecord', request),
            delta = decode(frames.find((p) => p.id === mapEntry.id)),
            key = `${map}:${removed[0].id}`
        assert.equal(delta.cmd, 47)
        check(delta.map_info.objs.find((obj) => obj.obj_id === removed[0].id))
        assert.equal(f.state().worldObjects[key].time, 1800000020)
        assert.equal(f.state().storyCampaign.opening_story_complete, true)
        assert.equal(f.state().storyCampaign.status, 2)
        assert.deepEqual(f.state().storyCampaign.playable_successes, {})
        const stable = f.state().worldObjects[key]
        assert(!f.call('ClientBehaviourRecord', request).some((p) => p.id === mapEntry.id))
        assert.deepEqual(f.state().worldObjects[key], stable)
        f.store.transact(f.session.id, 0, (s) => {
            // An already-accepted opening can be restored without replaying its
            // callback. The existing run admission time is the only recovery fact.
            delete s.worldObjects[key].time
            delete s.worldObjects[key].next_time
            assert.equal(ensureStoryCampaignScene(f.tables, s, 1800000040), true)
        })
        check(f.state().worldObjects[key])
        assert.equal(f.state().worldObjects[key].time, 1800000000)
        assert.equal(f.state().storyCampaign.opening_story_complete, true)
        assert.equal(f.state().storyCampaign.status, 2)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
