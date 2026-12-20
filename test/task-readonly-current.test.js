import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { queryDraft } from '../src/query-draft.js'
import { hiddenTaskPetGuids } from '../src/task-pet-presentation.js'
import { deliveryKey } from '../src/task-delivery.js'
import { workFoodTaskConditionValue } from '../src/task-work-food-witness.js'
import { readRegisteredFinishSource } from '../src/finish-condition-sources.js'
import { registerTasks } from '../src/handlers/tasks.js'

test('ordinary task readers keep task lists and epochs borrowed while real edits remain private', () => {
    const f = petModelFixture('task-readonly-current')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.taskRecords ??= []
            state.taskEpochs ??= {}
        })
        const base = f.state(),
            draft = queryDraft(base, true, true),
            state = draft.state,
            task = base.tasks[0],
            context = { taskId: task.task_id, nodeId: task.nodes[0].node_id, index: 0 },
            callbacks = registerTasks(() => {}, f.tables),
            readCompleted = (value, id) =>
                readRegisteredFinishSource(
                    { state: value, facts: new Map() },
                    { sourceKey: 'completed-task', tokens: [2007, id] },
                )
        assert.deepEqual(hiddenTaskPetGuids(f.tables, state), hiddenTaskPetGuids(f.tables, base))
        assert.equal(
            deliveryKey(state, context.taskId, context.nodeId, 0),
            deliveryKey(base, context.taskId, context.nodeId, 0),
        )
        assert.equal(workFoodTaskConditionValue({}, state, context, 7), 7)
        assert.deepEqual(callbacks.recoverCompletedCampaignTasks({ state }), [])
        assert.equal(readCompleted(state, task.task_id), readCompleted(base, task.task_id))
        for (const key of ['tasks', 'taskRecords', 'taskEpochs'])
            assert(draft.borrowed(key), key + ' must not request an editable copy for a read')

        const old = structuredClone(base.taskRecords)
        state.taskRecords.push({ task_id: 987654, count: 1 })
        assert.equal(readCompleted(state, 987654), 1, 'a private write invalidates the previous membership input')
        assert.equal(readCompleted(base, 987654), 0)
        assert.deepEqual(base.taskRecords, old, 'discarding the draft leaves the published account unchanged')
    } finally {
        f.store.close()
    }
})
