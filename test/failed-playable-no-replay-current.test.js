import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'

test('failed investigation records cannot synthesize steps or finish on login; current callbacks remain the only completion source', () => {
    const f = petModelFixture('investigation-no-history-replay')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
            state.tasks = [
                {
                    task_id: 106013,
                    nodes: [{ ...makeNode(new TaskGraphs(f.tables).get(106013), 6, state), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1799999900,
                },
            ]
            state.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1 && row.id !== 106013)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.playableRuns = {
                62026: { play_id: 62026, map_id: 100, status: 1, finish_step: 0, time: 1799999900, sub_datas: [] },
            }
            delete state.playableFinishes?.[62026]
            delete state.pendingTaskScene
            delete state.pendingTaskStorySync
        })
        for (const id of [9406, 9404])
            f.store.recordFailure(f.session.id, id, 'error:' + ErrorCode.InvalidArgument, 1800000000000)
        const run = structuredClone(f.state().playableRuns[62026])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().playableRuns[62026], run)
        assert.equal(f.state().playableFinishes?.[62026], undefined)
        assert.equal(f.state().tasks.find((task) => task.task_id === 106013).nodes[0].node_values[0], 0)
        f.call('PlayableStep', { playId: 62026, is_step: true, finish_step: 1 })
        f.call('PlayableFinish', { playId: 62026, score: 0, pos: {} })
        assert.equal(f.state().playableRuns[62026].status, 3)
        assert(f.state().playableFinishes[62026])
    } finally {
        f.store.close()
    }
})
