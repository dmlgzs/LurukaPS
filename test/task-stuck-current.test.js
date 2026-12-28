import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { storyCampaignConfig } from '../src/story-campaign.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { committedPlayer } from './helpers/committed-player.js'

test('9887 maintenance notification counts only online unpaused no-progress time and rolls back failed encoding', () => {
    const f = petModelFixture('task-stuck-current'),
        dungeon = f.tables.find('dungeon', 10031),
        route = storyCampaignConfig(f.tables, dungeon.groupId, dungeon.dungeonGroupOrder),
        graph = new TaskGraphs(f.tables).get(route.taskIds[0]),
        threshold = Number(f.tables.get('game').find((row) => row.title === 'TASK_DEADLOCK_DETECTION_TIME').value),
        entry = f.protocol.byName.get('CSPrototTaskStuckSync'),
        encode = f.protocol.encode.bind(f.protocol)
    let now = 1800000000
    f.game.clock = () => now
    const tick = () => f.game.tickRequest(f.session.id, f.session),
        notices = (frames) => frames.filter((frame) => frame.id === entry.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // An admitted chapter checkpoint isolates the timer; no chapter replay.
            s.world.map_id = route.scenes[0].scene.id
            s.world.client_loaded = true
            s.world.pause = { operate: false, updated_at: now }
            s.storyCampaign = {
                dungeon_id: route.dungeon.id,
                group_id: dungeon.groupId,
                difficulty: dungeon.dungeonGroupOrder,
                map_id: s.world.map_id,
                scenes: route.scenes.map(({ scene }) => scene.id),
                task_ids: route.taskIds,
                completed_scenes: [],
                scene_objects: [],
                status: 2,
                start_time: now,
                instance_id: 1,
            }
            s.tasks = [
                {
                    task_id: graph.config.id,
                    nodes: [makeNode(graph, graph.start, s)],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: now,
                },
            ]
        })
        assert.equal(notices(tick()).length, 0)
        now += threshold - 1
        assert.equal(notices(tick()).length, 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pause = { operate: true, updated_at: now }
        })
        tick()
        now += 300
        assert.equal(notices(tick()).length, 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pause = { operate: false, updated_at: now }
        })
        tick()
        now += 10000
        f.session.token = 'new-test-connection'
        assert.equal(notices(tick()).length, 0, 'a new connection does not charge the offline gap')
        now++
        const first = notices(tick())
        assert.equal(first.length, 1)
        const record = f.protocol.decode(entry.rsp, first[0].payload).stuck_record
        assert.equal(record.task_id, graph.config.id)
        assert.equal(record.times, 1)
        assert.equal(record.previous_stuck_time, 0)
        assert.equal(record.is_sync, false)
        now += 1000
        assert.equal(notices(tick()).length, 0, 'one prompt per unchanged interval')
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks[0].nodes[0].client_before = true
        })
        tick()
        now += threshold
        const snapshot = structuredClone(f.state())
        f.protocol.encode = (type, data) => {
            if (type === entry.rsp) throw Error('stuck-sync-codec')
            return encode(type, data)
        }
        assert.throws(tick, /stuck-sync-codec/)
        assert.deepEqual(f.state(), snapshot)
        f.protocol.encode = encode
        const next = notices(tick())
        assert.equal(next.length, 1)
        const second = f.protocol.decode(entry.rsp, next[0].payload).stuck_record
        assert.equal(second.times, 2)
        assert.equal(second.previous_stuck_time, record.stuck_time)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.storyCampaign.task_stuck,
            f.state().storyCampaign.task_stuck,
        )
        assert.equal(f.state().tasks[0].nodes[0].node_id, graph.start, 'a prompt never skips the task')
        f.store.transact(f.session.id, 0, (s) => {
            s.storyCampaign.status = 3
        })
        now += threshold
        assert.equal(notices(tick()).length, 0)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
