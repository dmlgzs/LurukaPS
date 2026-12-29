import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'
import { registerTasks } from '../src/handlers/tasks.js'

test('9881 and 9883 publish all acknowledgements before their single reply and 9882 publishes the final nodes once', (t) => {
    const f = petModelFixture('task-batch-current'),
        graphs = new TaskGraphs(f.tables)
    t.after(() => f.store.close())
    f.game.syncOptimization = false
    const pair = [
        { task_id: 203003, node_id: 2 },
        { task_id: 204003, node_id: 3 },
    ]
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10101)))
        for (const { task_id, node_id } of pair) acceptTask(graphs.get(task_id), s, 1800000000, [node_id])
    })
    const rows = (name, params, before) => {
        const frames = f.call('MultiTaskClient' + name, { task_params: params })
        const id = f.protocol.byName.get('CSProtoMultiTaskClient' + name).id
        const reply = frames.findIndex((p) => p.id === id)
        assert(reply >= 0)
        const updates = frames.filter((p, i) => p.id === 9853 && i < reply === before)
        assert.equal(updates.length, 1)
        const data = f.protocol.decode(f.protocol.byId.get(9853).rsp, updates[0].payload)
        return pair.map(({ task_id }) => data.tasks.find((r) => r.task_id === task_id).nodes[0])
    }
    const prior = structuredClone(f.state().tasks)
    assert.throws(() => f.call('MultiTaskClientBefore', { task_params: [pair[0], pair[0]] }), /Duplicate task callback/)
    assert.deepEqual(f.state().tasks, prior)
    assert(rows('Before', pair, true).every((n) => n.client_before))
    f.store.transact(f.session.id, 0, (s) => {
        s.taskEvents ??= {}
        for (const { task_id, node_id } of pair) s.taskEvents[deliveryKey(s, task_id, node_id, 0)] = 1
    })
    assert(
        rows(
            'CondAfter',
            pair.map((p) => ({ ...p, indexes: [0] })),
            true,
        ).every((n) => n.client_cond_after[0]),
    )
    assert.deepEqual(
        rows('After', pair, false).map((n) => n.node_id),
        [3, 4],
    )
})

test('campaign client batches keep one notification for each new task end after the final snapshot', (t) => {
    const f = petModelFixture('task-batch-ends'),
        graphs = new TaskGraphs(f.tables)
    t.after(() => f.store.close())
    f.game.syncOptimization = false
    const params = [203003, 204003].map((task_id) => ({ task_id, node_id: graphs.get(task_id).end }))
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        for (const { task_id, node_id } of params) {
            const task = acceptTask(graphs.get(task_id), s, 1800000000, [node_id])
            task.nodes[0].client_before = true
        }
    })
    const notify = f.protocol.byName.get('CSProtoNotifyTaskEndNode')
    const call = () => f.call('MultiTaskClientAfter', { task_params: params })
    const frames = call(),
        first = frames.findIndex((p) => p.id === notify.id)
    assert(
        first > frames.findIndex((p) => p.id === 9853) &&
            frames.findIndex((p) => p.id === 9853) > frames.findIndex((p) => p.id === 9882),
    )
    assert.deepEqual(
        frames.filter((p) => p.id === notify.id).map((p) => f.protocol.decode(notify.rsp, p.payload).task_id),
        params.map((p) => p.task_id),
    )
    assert(!call().some((p) => p.id === notify.id))
})

test('905 parent recovery publishes the successor once without a synthetic CondAfter acknowledgement', (t) => {
    const f = petModelFixture('task-parent-after-win')
    t.after(() => f.store.close())
    const state = structuredClone(f.state()),
        graphs = new TaskGraphs(f.tables)
    state.tasks = []
    acceptTask(graphs.get(404002), state, 1800000000, [5])
    state.storyCampaignClears = {
        905: { count: 1, time: 1800000000, task_proof: { victory_task_id: 404001, task_ids: [404001] } },
    }
    const { recoverCompletedCampaignTasks } = registerTasks(() => {}, f.tables)
    const frames = []
    const c = {
        tables: f.tables,
        state,
        id: f.session.id,
        now: 1800000001,
        pushBefore: (name) => assert.notEqual(name, 'CSProtoTaskSync'),
        push: (name, data) => {
            if (name === 'CSProtoTaskSync') frames.push(structuredClone(data))
        },
    }
    assert.deepEqual(recoverCompletedCampaignTasks(c), [{ task_id: 404002, node_id: 5 }])
    assert.deepEqual(recoverCompletedCampaignTasks(c), [])
    assert.equal(frames.length, 1)
    assert.equal(frames[0].tasks[0].nodes[0].node_id, 3)
    assert(state.tasks[0].finish_nodes.includes(5))
})
