import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode, nodeConditions, conditionValue } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'
import { validateTaskScanEvent } from '../src/task-condition-events.js'
import { ErrorCode } from '../src/error-codes.js'

test('9904 current scan condition records only the configured scope and advances600001/17 once with rollback', () => {
    const f = petModelFixture('current-task-scan'),
        graphs = new TaskGraphs(f.tables),
        graph = graphs.get(600001),
        condition = nodeConditions(graph.nodes.get(17))[0],
        scope = condition.__type_TaskConditionBaseData.__type_TaskCondScanCountData.spatialScope,
        center = Object.fromEntries(['x', 'y', 'z'].map((axis) => [axis, Math.round(scope.position[axis] * 100)])),
        report = { key: 2789, args: [0, 600001, 17, 0, 1] },
        current = () => f.state().tasks.find((row) => row.task_id === 600001),
        position = (map, pos) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.world.map_id = map
                s.world.pos = { ...pos }
            }),
        before = f.protocol.encode.bind(f.protocol)
    try {
        assert.equal(condition.conditionId, 2789)
        assert.equal(condition.contentType, 16500)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = scope.sceneId
            s.world.pos = center
            s.tasks = [
                {
                    task_id: 600001,
                    nodes: [{ ...makeNode(graph, 17, s), client_before: true }],
                    finish_nodes: [13, 12, 15, 16],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1799999990,
                },
            ]
            s.taskEpochs[600001] = 4
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
        })
        const unchanged = (request, message) => {
            const snapshot = structuredClone(f.state())
            assert.throws(() => f.call('ClientBehaviourRecord', request), message)
            assert.deepEqual(f.state(), snapshot)
        }
        unchanged({ ...report, args: [1, 600001, 17, 0, 1] }, /target mismatch/)
        unchanged({ ...report, args: [0, 600001, 17, 1, 1] }, /condition mismatch/)
        position(100, center)
        unchanged(report, /different map/)
        position(scope.sceneId, { ...center, x: center.x + 10000 })
        unchanged(report, /outside its configured scope/)
        assert.throws(
            () => f.call('TaskClientCondAfter', { task_id: 600001, node_id: 17, indexes: [0] }),
            /condition not complete/,
        )
        position(scope.sceneId, center)
        f.protocol.encode = (type, value) => {
            if (type === f.protocol.byName.get('CSProtoTaskSync').rsp) throw Error('scan-sync-codec')
            return before(type, value)
        }
        unchanged(report, /scan-sync-codec/)
        f.protocol.encode = before
        const frames = f.call('ClientBehaviourRecord', report),
            eventKey = deliveryKey(f.state(), 600001, 17, 0)
        assert(frames.some((frame) => frame.id === f.protocol.byName.get('CSProtoTaskSync').id))
        assert.equal(current().nodes[0].node_values[0], 1)
        assert.equal(f.state().taskEvents[eventKey], 1)
        assert(!f.state().clientBehaviour?.some((row) => row.key === 2789))
        position(scope.sceneId, { ...center, x: center.x + 10000 })
        f.call('ClientBehaviourRecord', report)
        assert.equal(f.state().taskEvents[eventKey], 1, 'retry outside the original scope does not add progress')
        f.call('TaskClientCondAfter', { task_id: 600001, node_id: 17, indexes: [0] })
        f.call('TaskClientAfter', { task_id: 600001, node_id: 17 })
        assert(current().finish_nodes.includes(17))
        assert(current().nodes.some((row) => row.node_id === 18))
        f.call('ClientBehaviourRecord', report)
        assert.equal(f.state().taskEvents[eventKey], 1)
        f.store.transact(f.session.id, 0, (s) => {
            s.taskEpochs[600001]++
            const task = s.tasks.find((row) => row.task_id === 600001)
            task.nodes = [{ ...makeNode(graph, 17, s), client_before: true }]
            task.finish_nodes = [13, 12, 15, 16]
        })
        assert.equal(conditionValue(condition, f.state(), { taskId: 600001, nodeId: 17, index: 0 }), 0)
        unchanged(report, /outside its configured scope/)
    } finally {
        f.protocol.encode = before
        f.store.close()
    }
})

test('scan spatial watcher permits an absent scope without manufacturing progress or a server delay timer', () => {
    // Controlled payload-shape boundary. The203005 asset still has this shape,
    // but is not in the current task admission table; do not revive that task.
    const state = { world: { map_id: 0, pos: {} }, taskEvents: {} },
        before = structuredClone(state)
    validateTaskScanEvent({ state }, { delayTime: 2 })
    validateTaskScanEvent({ state }, { delayTime: 0, spatialScope: { enabled: false } })
    assert.deepEqual(state, before)
    assert.throws(
        () => validateTaskScanEvent({ state }, { delayTime: -1 }),
        (error) => error.code === ErrorCode.GameConfig,
    )
})
