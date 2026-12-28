import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import * as access from '../src/world-point-access.js'

test('current task static recovery follows native stage order and preserves same-scene and cross-scene campaign progress', () => {
    const f = petModelFixture('campaign-task-static-recovery-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        graphs = new TaskGraphs(f.tables)
    const selectTask = (taskId, nodeId) =>
        f.store.transact(f.session.id, 0, (s) => {
            const ids = s.storyCampaign.task_ids
            s.tasks = s.tasks.filter((t) => !ids.includes(t.task_id))
            s.tasks.push({
                task_id: taskId,
                nodes: [{ ...makeNode(graphs.get(taskId), nodeId, s), client_before: true }],
                finish_nodes: [],
                reward_nodes: [],
                start_time: 1800000000,
                client_trace: true,
            })
            for (const id of ids.slice(0, ids.indexOf(taskId)))
                if (!s.taskRecords.some((t) => t.task_id === id))
                    s.taskRecords.push({ task_id: id, count: 1, time: 1800000000 })
            s.world.points = []
        })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(graphs.get(107016), 41, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1800000000,
                },
            ]
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10053)))
        })
        f.call('CampaignCreate', { group_id: 205, difficulty: 2 })
        selectTask(104001, 6)
        assert.equal(state().world.map_id, 6224)
        const point = f.tables.find('world_borthpos', 6224001),
            reply = f.protocol.byName.get('CSProtoWorldPoint').rsp,
            before = structuredClone(state()),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === reply) {
                intercepted = true
                throw Error('static-recovery-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('WorldPoint', { point_id: point.id }), /static-recovery-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sql,
        )
        const sameScenePackets = f.call('WorldPoint', { point_id: point.id })
        assert(
            !sameScenePackets
                .filter((packet) => packet.id === 9103)
                .some((packet) => f.protocol.decode(f.protocol.byId.get(9103).rsp, packet.payload).cmd === 256),
            'same-scene recovery must not rebuild its SceneProxy',
        )
        assert.deepEqual(state().world.pos, f.tables.position(point).pos)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().taskRecords, before.taskRecords)
        assert.deepEqual(state().storyCampaign, before.storyCampaign)
        assert.deepEqual(state().world.points, [])
        const ended = structuredClone(state())
        ended.storyCampaign.status = 3
        assert.equal(access.currentCampaignTaskRecoveryPoint(f.tables, ended, point, {}), null)
        const wrongPhase = structuredClone(state())
        wrongPhase.tasks.find((t) => t.task_id === 104001).nodes = [
            { ...makeNode(graphs.get(104001), 4, wrongPhase), client_before: true },
        ]
        assert.equal(
            access.currentCampaignTaskRecoveryPoint(f.tables, wrongPhase, point, {}),
            null,
            'a former checkpoint expires with its keep-list stage',
        )
        assert.equal(
            access.currentCampaignTaskRecoveryPoint(f.tables, state(), point, { is_keep_playable: true }),
            null,
        )
        const overlap = structuredClone(state())
        overlap.tasks.unshift({ task_id: 104006, nodes: [makeNode(graphs.get(104006), 6, overlap)] })
        overlap.tasks.find((task) => task.task_id === 104001).nodes.push(makeNode(graphs.get(104001), 4, overlap))
        assert.equal(
            access.currentCampaignTaskRecoveryPoint(f.tables, overlap, point, {}),
            null,
            'static metadata order wins over a second matching keep-list',
        )
        assert.equal(
            access.currentCampaignTaskRecoveryPoint(f.tables, overlap, f.tables.find('world_borthpos', 6224008), {})
                ?.task_id,
            104001,
        )
        assert.equal(
            access.currentCampaignTaskRecoveryPoint(f.tables, overlap, f.tables.find('world_borthpos', 6228007), {}),
            null,
            'dungeon task order wins over the array order of concurrently active records',
        )
        selectTask(104006, 6)
        const next = f.tables.find('world_borthpos', 6228007),
            cross = structuredClone(state())
        assert.equal(cross.world.map_id, 6224, 'prepared next-task checkpoint still awaits its scene transition')
        const crossScenePackets = f.call('WorldPoint', { point_id: next.id }),
            entered = crossScenePackets
                .filter((packet) => packet.id === 9103)
                .map((packet) => f.protocol.decode(f.protocol.byId.get(9103).rsp, packet.payload))
                .find((message) => message.map_id === 6228)
        // Current SceneService060287dd enters only for49/256; its19 handler
        // 060287e2 explicitly returns when the target map differs from CurWorldId.
        assert.equal(entered?.cmd, 256, 'cross-scene recovery must reach the actual client EnterScene path')
        assert.equal(state().world.map_id, 6228)
        assert.deepEqual(state().world.pos, f.tables.position(next).pos)
        assert.equal(state().storyCampaign.instance_id, cross.storyCampaign.instance_id)
        assert.equal(state().storyCampaign.map_id, 6228)
        assert.deepEqual(
            state().storyCampaign.completed_scenes,
            cross.storyCampaign.completed_scenes,
            'recovery is not a scene-clear witness',
        )
        assert.deepEqual(state().tasks, cross.tasks)
        assert.deepEqual(state().taskRecords, cross.taskRecords)
        assert.deepEqual(state().world.points, [])
        assert.equal(state().worldPointRewardRevision, cross.worldPointRewardRevision)
        f.call('CampaignQuit')
        assert.throws(() => f.call('WorldPoint', { point_id: next.id }), /Point is not unlocked/)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
