import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, asList, makeNode, nodeConditions } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'
import { taskRangeContains, taskRangeShape, validateTaskRangeEvent } from '../src/task-condition-events.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration()
// Row 11030403 of the 1.1 table, which task 110304 refers to.
const polygon = {
    id: 11030403,
    sceneId: 204,
    type: 1,
    height: 10,
    areaPos: '210.12|35.37|403.58',
    vertices: '-14.81#0#25.97|12.69#0#26.81|13.74#0#-21.6|-15.35#0#-20.82',
}
const withAreas = (...rows) => {
    const tables = new Tables(config.tables)
    tables.cache.set('world_area_unit_define', rows)
    return tables
}
const at = (x, y, z) => ({ x: Math.round(x * 100), y: Math.round(y * 100), z: Math.round(z * 100) })
const range = (areaId) => ({ shapeType: 0, areaId })
const nodeRanges = (node) =>
    nodeConditions(node)
        .map((condition) => condition.__type_TaskConditionBaseData)
        .filter((base) => base?.__type_TaskCondRangeTriggerData)

test('a range that names an area uses the shape of the area table', () => {
    const box = { ...polygon, id: 2, type: 0, areaPos: '0|0|0', vertices: '4#0#2' },
        sphere = { ...polygon, id: 3, type: 2, areaPos: '0|0|0', vertices: '5#0#0', height: 0 },
        cylinder = { ...polygon, id: 4, type: 3, areaPos: '0|0|0', vertices: '5#0#0' },
        broken = { ...polygon, id: 5, vertices: '1#0#1|2#0#2' },
        tables = withAreas(polygon, box, sphere, cylinder, broken),
        contains = (id, point, tolerance) => taskRangeContains(taskRangeShape(tables, range(id)), point, tolerance)

    assert(contains(11030403, at(210.12, 36, 403.58)))
    assert(contains(11030403, at(210.12 - 14, 45, 403.58 + 25)))
    assert(!contains(11030403, at(210.12, 46, 403.58)), 'above the area')
    assert(!contains(11030403, at(210.12, 35, 403.58)), 'below the area')
    assert(!contains(11030403, at(210.12 + 15, 36, 403.58)))
    assert(contains(11030403, at(210.12 + 15, 36, 403.58), 2), 'the position tolerance also widens a polygon')
    assert(!contains(11030403, at(210.12 + 16, 36, 403.58), 2))

    assert(contains(2, at(2, 10, 1)) && !contains(2, at(2.1, 5, 0)) && !contains(2, at(0, -0.1, 0)))
    assert(contains(3, at(0, -4.9, 0)) && !contains(3, at(0, 5, 0)))
    assert(contains(4, at(4.9, 10, 0)) && !contains(4, at(4.9, -1, 0)) && !contains(4, at(5, 5, 0)))
    for (const id of [5, 6])
        assert.throws(
            () => taskRangeShape(tables, range(id)),
            (error) => error.code === ErrorCode.GameConfig,
        )
    const own = { shapeType: 1, areaId: 11030403 }
    assert.equal(taskRangeShape(tables, own), own, 'a shape of its own takes precedence')
})

test('every connected range condition of the loaded tasks accepts its report', () => {
    const tables = new Tables(config.tables),
        graphs = new TaskGraphs(tables)
    let count = 0
    for (const { id } of tables.get('task')) {
        const graph = graphs.get(id)
        for (const node of graph.nodes.values()) {
            if (!asList(node.prevNodeIdList).length) continue
            for (const { mapData, __type_TaskCondRangeTriggerData: data } of nodeRanges(node)) {
                // The client keeps a soft-lock range to itself.
                if (data.softLockNotify) continue
                const active = { node_id: node.id, client_before: true },
                    state = { world: { map_id: mapData.sceneId, pos: at(0, 0, 0) } }
                validateTaskRangeEvent(
                    { tables, state },
                    { task_id: id, client_trace: true, nodes: [active] },
                    data,
                    0,
                    { graph, node: active },
                )
                count++
            }
        }
    }
    assert(count > 0)
})

for (const [name, sceneless] of [
    ['entering a polygon area and reporting it completes the task condition', false],
    ['a range without a scene is judged in the scene the player is in', true],
])
    test(name, () => {
        const tables = withAreas(polygon),
            graphs = new TaskGraphs(tables),
            taskId = 202005,
            nodeId = 8,
            read = TaskGraphs.prototype.get,
            graph = { ...graphs.get(taskId) },
            node = structuredClone(graph.nodes.get(nodeId)),
            [base] = nodeRanges(node),
            map = base.mapData.sceneId
        Object.assign(base.__type_TaskCondRangeTriggerData, range(polygon.id))
        if (sceneless) base.mapData.sceneId = 0
        graph.nodes = new Map(graph.nodes).set(nodeId, node)
        TaskGraphs.prototype.get = function (id) {
            return id === taskId ? graph : read.call(this, id)
        }
        const protocol = new Protocol(config.base),
            store = new Store(':memory:', { layoutVersion: 5 }),
            session = {},
            game = new Game(protocol, store, tables, { clock: () => 1800000000 })
        let seq = 1
        const call = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
        }
        try {
            call('EnterGame', { open_id: 'task-range-area' })
            const state = () => store.load(session.id).state
            store.transact(session.id, 0, (s) => {
                s.world.map_id = map
                s.player.basic_info.lv = 30
                s.taskEpochs = { ...s.taskEpochs, [taskId]: 1 }
                s.tasks = [
                    {
                        task_id: taskId,
                        start_time: 1800000000,
                        nodes: [makeNode(graph, nodeId, s)],
                        finish_nodes: asList(graph.nodes.get(nodeId).prevNodeIdList),
                        reward_nodes: [],
                        client_trace: false,
                    },
                ]
            })
            const s = state(),
                manager = s.player.group_mgrs.find((row) => row.type === 1),
                uuid = manager.groups.find((row) => row.id === manager.cur_group).control,
                move = (pos) =>
                    call('StateUpdate', { move_msg: { map_id: map, move: [{ uuid, info: { pos, angle: 0 } }] } }),
                accepted = () => state().taskEvents?.[deliveryKey(state(), taskId, nodeId, 0)] ?? 0
            call('TaskClientBefore', { task_id: taskId, node_id: nodeId })
            call('TaskClientTrace', { task_id: taskId, is_trace: true })
            move(at(240, 36, 403))
            call('ClientBehaviourRecord', { key: 2519, args: [0, taskId, nodeId, 0, 1] })
            assert.equal(accepted(), 0, 'a report from outside waits')
            move(at(210, 36, 403))
            assert.equal(accepted(), 1)
        } finally {
            TaskGraphs.prototype.get = read
            store.close()
        }
    })
