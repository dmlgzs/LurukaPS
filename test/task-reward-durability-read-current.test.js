import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { queryDraft } from '../src/query-draft.js'

test('current task trace classifies reward durability without opening an untouched ledger', () => {
    const f = petModelFixture('task-reward-durability-read'),
        transact = f.store.transact.bind(f.store),
        entry = f.protocol.byName.get('CSProtoTaskClientTrace'),
        taskId = 203003
    let checked = false
    try {
        transact(f.session.id, 0, (state) => {
            state.tasks = []
            Object.assign(state.world, f.tables.position(f.tables.find('world_borthpos', 10101)))
            acceptTask(new TaskGraphs(f.tables).get(taskId), state, f.game.clock(), [2])
        })
        f.call('TaskClientBefore', { task_id: taskId, node_id: 2 })
        f.store.flushPending()
        f.store.transact = (id, message, fn, options) => {
            if (message === entry.id) {
                checked = true
                assert(options.local && options.defer)
                const rows = Object.freeze({ old: Object.freeze([{ itemtype: 3, itemid: 401, itemnum: 1 }]) }),
                    base = { taskAfterReceipts: rows },
                    draft = queryDraft(base, true, true)
                assert.equal(options.persistWhen(draft.state, base), false)
                assert(draft.borrowed('taskAfterReceipts'), 'the read must leave the editable getter unopened')
                assert.equal(draft.projection().taskAfterReceipts, rows)
                const changed = (receipts) => {
                    const edit = queryDraft(base, true, true)
                    edit.state.taskAfterReceipts = receipts
                    return options.persistWhen(edit.state, base)
                }
                assert.equal(changed({ ...rows, empty: [] }), false)
                assert.equal(changed({ old: [{ itemtype: 3, itemid: 401, itemnum: 2 }] }), false)
                assert.equal(changed({ ...rows, fresh: [{ itemtype: 3, itemid: 401, itemnum: 1 }] }), true)
                assert.equal(changed(undefined), false)
                const itemEdit = queryDraft(base, true, true)
                itemEdit.state.taskItemRevision = 1
                assert.equal(options.persistWhen(itemEdit.state, base), true)
                assert(itemEdit.borrowed('taskAfterReceipts'))
                assert.equal(options.persistWhen(queryDraft({}).state, {}), false)
            }
            return transact(id, message, fn, options)
        }
        const before = f.state().tasks.find((row) => row.task_id === taskId).nodes,
            packets = f.call('TaskClientTrace', { task_id: taskId, is_trace: true })
        assert(checked)
        assert(packets.some((packet) => packet.id === entry.id))
        assert(f.store.pending.has(f.session.id), 'trace metadata must retain the existing deferred commit')
        assert.deepEqual(f.state().tasks.find((row) => row.task_id === taskId).nodes, before)
        f.store.flushPending()
        assert(f.state().tasks.find((row) => row.task_id === taskId).client_trace)
    } finally {
        f.store.transact = transact
        f.store.close()
    }
})
