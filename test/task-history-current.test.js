import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { TaskGraphs } from '../src/tasks.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { suspendUnavailableTasks, suspendedTaskIds } from '../src/task-compatibility.js'
import { projectTaskHistory } from '../src/task-history-projection.js'
import { grantRewards } from '../src/rewards.js'
import { taskItemCount } from '../src/task-items.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    graphs = new TaskGraphs(tables)
const oldTask = () => ({
    task_id: 208013,
    nodes: [{ node_id: 11, node_values: [0], client_before: true, client_cond_after: [false] }],
    finish_nodes: [3, 5, 8],
    reward_nodes: [],
    client_trace: true,
    start_time: 1700000000,
})
const archived = () => ({
    tasks: [],
    taskEpochs: { 208013: 1 },
    taskRecords: [],
    taskFinishReceipts: {},
    compatibilityDiagnostics: {
        suspendedTasks: {
            '208013:1': {
                version: '1.0.0',
                reason: 'unavailableCurrentTaskNode',
                task: oldTask(),
                missingNodeIds: [5],
                nodeSource: 'unidentified-persistent-reference',
            },
        },
    },
})

test('history-only task compatibility preserves raw facts and archives, restores once and never rewinds a later missing active node', () => {
    const graph = graphs.get(208013)
    assert(graph.nodes.has(11) && !graph.nodes.has(5))
    const direct = { tasks: [oldTask()] },
        directBefore = structuredClone(direct)
    assert.deepEqual(suspendUnavailableTasks(tables, direct, graphs), [])
    assert.deepEqual(direct, directBefore)
    const value = { tasks: [{ ...oldTask(), reward_nodes: [5] }] },
        saved = structuredClone(value)
    const wire = projectTaskHistory(graphs, value)
    assert.deepEqual(wire.tasks[0].finish_nodes, [3, 8])
    assert.deepEqual(wire.tasks[0].reward_nodes, [])
    assert.deepEqual(value, saved)
    const s = archived(),
        originalArchive = structuredClone(s.compatibilityDiagnostics.suspendedTasks)
    suspendUnavailableTasks(tables, s, graphs)
    assert.deepEqual(s.tasks, [oldTask()])
    assert.deepEqual(s.compatibilityDiagnostics.suspendedTasks, originalArchive)
    assert.equal(s.compatibilityDiagnostics.taskHistoryRestorations['208013:1'].epoch, 1)
    assert.deepEqual(suspendedTaskIds(s), [])
    const stable = structuredClone(s)
    suspendUnavailableTasks(tables, s, graphs)
    assert.deepEqual(s, stable)
    const removed = structuredClone(s)
    removed.tasks = []
    suspendUnavailableTasks(tables, removed, graphs)
    assert.deepEqual(removed.tasks, [], 'a consumed restoration must not undo explicit removal')
    const laterEpoch = archived()
    laterEpoch.taskEpochs[208013] = 2
    suspendUnavailableTasks(tables, laterEpoch, graphs)
    assert.deepEqual(laterEpoch.tasks, [])
    const completed = archived()
    completed.taskRecords.push({ task_id: 208013, count: 1, time: 1 })
    suspendUnavailableTasks(tables, completed, graphs)
    assert.deepEqual(completed.tasks, [])
    // A synthetic later graph revision must archive new progress instead of
    // overwriting the restored source or replaying its earlier node11.
    s.tasks[0].nodes[0].node_id = 15
    s.tasks[0].finish_nodes.push(11)
    const future = { ...graph, nodes: new Map(graph.nodes) }
    future.nodes.delete(15)
    const changedGraphs = {
        get: (id) => {
            assert.equal(id, 208013)
            return future
        },
    }
    assert.deepEqual(suspendUnavailableTasks(tables, s, changedGraphs), [208013])
    assert.deepEqual(s.compatibilityDiagnostics.suspendedTasks['208013:1'], originalArchive['208013:1'])
    assert.equal(
        Object.values(s.compatibilityDiagnostics.suspendedTasks).filter((r) => r.task.nodes[0].node_id === 15).length,
        1,
    )
    const stopped = structuredClone(s)
    suspendUnavailableTasks(tables, s, changedGraphs)
    assert.deepEqual(s, stopped)
})

test('current Game restores task208013 at node11, projects history and resumes its real one-item submission atomically', () => {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let session = {},
        seq = 1
    const name = 'current-task-history',
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    const account = store.login(name, (id, open) => {
        const s = seedPlayer(tables, id, open)
        delete s.starterProfile
        delete s.normalStarterAvatar
        s.characterCustomized = true
        s.player.basic_info.lv = 30
        s.player.basic_info.lock_system = []
        Object.assign(s, archived())
        s.taskRecords = tables
            .get('task')
            .filter((r) => r.type === 1)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        Object.assign(s.world, tables.position(tables.find('world_borthpos', 20002)))
        // Explicit already-owned task-item checkpoint, not a replay of NPC8's award.
        grantRewards(tables, s, [{ itemtype: 20, itemid: 450002, itemnum: 1 }])
        return s
    })
    const state = () => store.load(account.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(account.id),
        call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            assert(e, 'current protocol is missing: ' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        current = () => state().tasks.find((t) => t.task_id === 208013),
        assertWire = (packets) => {
            for (const p of packets.filter((p) => p.id === protocol.byName.get('CSProtoTaskSync').id)) {
                const data = protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
                for (const task of data.tasks ?? []) {
                    const g = graphs.get(task.task_id)
                    for (const id of [...task.finish_nodes, ...task.reward_nodes]) assert(g.nodes.has(id))
                }
            }
        }
    try {
        const before = state(),
            stored = sql(),
            encode = protocol.encode,
            type = protocol.byName.get('CSProtoTaskSync').rsp
        protocol.encode = function (name, ...args) {
            if (name === type) throw Error('history restore codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => call('EnterGame', { open_id: name }), /history restore codec failure/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), stored)
        session = {}
        const login = call('EnterGame', { open_id: name })
        assertWire(login)
        assert.equal(current().nodes[0].node_id, 11)
        assert.deepEqual(current().finish_nodes, [3, 5, 8])
        assert.equal(state().taskEpochs[208013], 1)
        const archive = structuredClone(state().compatibilityDiagnostics.suspendedTasks['208013:1'])
        const rejectedState = state(),
            rejectedSQL = sql()
        assert.throws(
            () => call('TaskClientBefore', { task_id: 208013, node_id: 5 }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(state(), rejectedState)
        assert.deepEqual(sql(), rejectedSQL)
        const request = { task_id: 208013, node_id: 11, node_index: 0, items: [] }
        assertWire(call('TaskSubmitItem', request))
        assert.equal(taskItemCount(state(), 450002), 0)
        assert.equal(current().nodes[0].node_values[0], 1)
        const delivery = structuredClone(state().taskDeliveries['208013:1:11:0'])
        assert.deepEqual(delivery, { '20:450002': 1 })
        call('TaskSubmitItem', request)
        assert.equal(taskItemCount(state(), 450002), 0)
        assert.deepEqual(state().taskDeliveries['208013:1:11:0'], delivery)
        call('TaskClientCondAfter', { task_id: 208013, node_id: 11, indexes: [0] })
        assertWire(call('TaskClientAfter', { task_id: 208013, node_id: 11 }))
        assert(current().nodes.some((n) => n.node_id === 15))
        assert(current().finish_nodes.includes(5) && current().finish_nodes.includes(11))
        assert.deepEqual(state().compatibilityDiagnostics.suspendedTasks['208013:1'], archive)
        assert.equal(state().taskEpochs[208013], 1)
        session = {}
        assertWire(call('EnterGame', { open_id: name }))
        assert(current().nodes.some((n) => n.node_id === 15))
        assert.equal(taskItemCount(state(), 450002), 0)
        assert.deepEqual(JSON.parse(sql().state).taskDeliveries['208013:1:11:0'], delivery)
        assert(!state().taskRecords.some((r) => r.task_id === 208013 && r.count > 0))
    } finally {
        store.close()
    }
})
