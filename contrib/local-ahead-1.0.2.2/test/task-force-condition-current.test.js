import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import {
    TaskGraphs,
    conditionValue,
    forceConditionComplete,
    forceConditionSelection,
    makeNode,
    nodeConditions,
} from '../src/tasks.js'
import { registerTasks } from '../src/handlers/tasks.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    graphDir = path.resolve(tables.dir, '../Config/Task')
function rawNodes(id) {
    const raw = JSON.parse(fs.readFileSync(path.join(graphDir, `ast_task_client_${id}.json`), 'utf8'))
    return new Map(
        [...(raw.nodes ?? []), ...(raw.nextNodes ?? []), ...(raw.remainNodes ?? [])].map((e) => [
            e.__type_TaskBaseNodeData.id,
            e.__type_TaskBaseNodeData,
        ]),
    )
}

test('current force nodes select all or a quorum from beforeCondIds and never guess an unknown selector', () => {
    const all = rawNodes(816001).get(8)
    assert.equal(all.nodeType, 33)
    assert.deepEqual(forceConditionSelection(all), { candidates: [5, 6, 7], required: 3 })
    assert.equal(forceConditionComplete(all, { finish_nodes: [5, 6] }), false)
    assert.equal(forceConditionComplete(all, { finish_nodes: [5, 6, 7] }), true)
    const quorum = rawNodes(206010).get(33)
    assert.equal(quorum.nodeType, 33)
    assert.deepEqual(forceConditionSelection(quorum), { candidates: [15, 20], required: 1 })
    assert.equal(forceConditionComplete(quorum, { finish_nodes: [] }), false)
    assert.equal(forceConditionComplete(quorum, { finish_nodes: [20] }), true)
    // Reverse: malformed/unknown selectors are rejected instead of being
    // silently treated as "all" (which would let a client skip branches).
    for (const [source, mutate] of [
        [all, (n) => (n.__type_TaskForceConditonNodeData.selectType = 9)],
        [all, (n) => (n.__type_TaskForceConditonNodeData.specifiesNodeList = [5])],
        [all, (n) => (n.__type_TaskForceConditonNodeData.beforeCondIds = [])],
        [all, (n) => delete n.__type_TaskForceConditonNodeData],
        [quorum, (n) => (n.__type_TaskForceConditonNodeData.selectCount = 0)],
        [quorum, (n) => (n.__type_TaskForceConditonNodeData.selectCount = 3)],
    ]) {
        const config = structuredClone(source)
        mutate(config)
        assert.throws(() => forceConditionSelection(config), (e) => e.code === ErrorCode.GameConfig)
    }
})

test('an empty conditionList is unconditional, while a real condition is still evaluated', () => {
    const empty = { id: 1, nodeType: 30, __type_TaskConditionNodeData: { isKeyPoint: 0 } }
    assert.deepEqual(nodeConditions(empty), [])
    const graph = { config: { id: 1 }, nodes: new Map([[1, empty]]) }
    assert.deepEqual(makeNode(graph, 1, {}).node_values, [])
    const real = {
        id: 2,
        nodeType: 30,
        __type_TaskConditionNodeData: {
            conditionList: [
                {
                    conditionId: 2004,
                    __type_TaskConditionBaseData: { __type_TaskCondLevelData: { level: 99 } },
                },
            ],
        },
    }
    assert.equal(nodeConditions(real).length, 1)
    assert.equal(conditionValue(nodeConditions(real)[0], { player: { basic_info: { lv: 1 } } }), 0)
    assert.equal(conditionValue(nodeConditions(real)[0], { player: { basic_info: { lv: 99 } } }), 1)
})

// Handler-level vector: a real task table row plus a temporary graph copy that
// carries the force/empty/unknown nodes. This exercises the registered 9862
// handler, not only the pure helpers.
function fixture() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-force-condition-'))
    const raw = JSON.parse(fs.readFileSync(path.join(graphDir, 'ast_task_client_102010.json'), 'utf8'))
    const injected = [
        { id: 90000001, nodeType: 33, prevNodeIdList: [17], nextNodeIdList: [2], __type_TaskForceConditonNodeData: { selectType: 0, selectCount: 0, beforeCondIds: [4, 5] } },
        { id: 90000002, nodeType: 99, prevNodeIdList: [17], nextNodeIdList: [2] },
        { id: 90000003, nodeType: 30, prevNodeIdList: [17], nextNodeIdList: [2], __type_TaskConditionNodeData: { isKeyPoint: 0 } },
        {
            id: 90000004,
            nodeType: 30,
            prevNodeIdList: [17],
            nextNodeIdList: [2],
            __type_TaskConditionNodeData: {
                conditionList: [
                    { conditionId: 2004, __type_TaskConditionBaseData: { __type_TaskCondLevelData: { level: 999 } } },
                ],
            },
        },
    ]
    raw.nodes = [...(raw.nodes ?? []), ...injected.map((node) => ({ __type_TaskBaseNodeData: node, nodeMember: 0 }))]
    fs.mkdirSync(path.join(temp, 'Config', 'Task'), { recursive: true })
    fs.writeFileSync(path.join(temp, 'Config', 'Task', 'ast_task_client_102010.json'), JSON.stringify(raw))
    const wrapper = Object.assign(Object.create(tables), {
        dir: path.join(temp, 'Tables'),
        find: (name, id) => tables.find(name, id),
        get: (name) => tables.get(name),
    })
    const graph = new TaskGraphs(wrapper).get(102010)
    const state = seedPlayer(wrapper, 1, 'force-condition')
    state.tasks = []
    state.taskEpochs = { 102010: 1 }
    const handlers = new Map()
    registerTasks((name, fn) => handlers.set(name, fn), wrapper)
    const c = {
        id: 1,
        now: 100,
        state,
        push: () => {},
        pushBefore: () => {},
        randomInt: () => 0,
    }
    const setTask = (nodeId, finish = []) => {
        state.tasks = [
            {
                task_id: 102010,
                start_time: 1,
                nodes: [{ ...makeNode(graph, nodeId, state), client_before: true }],
                finish_nodes: [...finish],
                reward_nodes: [],
            },
        ]
    }
    const after = (nodeId) => handlers.get('TaskClientAfter')(c, { task_id: 102010, node_id: nodeId })
    return {
        graph,
        state,
        after,
        setTask,
        condAfter: (nodeId, indexes) =>
            handlers.get('TaskClientCondAfter')(c, { task_id: 102010, node_id: nodeId, indexes }),
        close: () => fs.rmSync(temp, { recursive: true, force: true }),
    }
}

test('9862 force node advances only after its selected branches finished and rejects an early callback', () => {
    const f = fixture()
    try {
        f.setTask(90000001, [4])
        assert.throws(() => f.after(90000001), /force condition/)
        assert(f.state.tasks[0].nodes.some((n) => n.node_id === 90000001))
        f.setTask(90000001, [4, 5])
        f.after(90000001)
        const task = f.state.tasks[0]
        assert.ok(task.finish_nodes.includes(90000001))
        assert.deepEqual(task.nodes.map((n) => n.node_id), [2])
    } finally {
        f.close()
    }
})

test('9862 empty condition node advances unconditionally; a real unmet condition and an unknown type still block', () => {
    const f = fixture()
    try {
        f.setTask(90000003)
        assert.throws(() => f.condAfter(90000003, [0]), /condition indexes/)
        f.after(90000003)
        assert.deepEqual(f.state.tasks[0].nodes.map((n) => n.node_id), [2])

        f.setTask(90000004)
        assert.throws(() => f.after(90000004), /conditions not complete/)
        assert(f.state.tasks[0].nodes.some((n) => n.node_id === 90000004))

        f.setTask(90000002)
        assert.throws(() => f.after(90000002), (e) => e.code === ErrorCode.FunctionClosed)
        assert(f.state.tasks[0].nodes.some((n) => n.node_id === 90000002))
    } finally {
        f.close()
    }
})
