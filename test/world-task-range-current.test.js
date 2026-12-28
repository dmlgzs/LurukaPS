import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { worldCondition } from '../src/handlers/world-objects.js'
import { worldSearchVisible } from '../src/world-search-visible.js'
import { ErrorCode } from '../src/error-codes.js'

const tables = new Tables(configuration().tables)

test('current600983 uses active task151 through end148 execution, independently of numeric node order and old completion records', () => {
    const row = tables.find('worldmap_100', 600983),
        graph = new TaskGraphs(tables).get(106010),
        state = { world: { map_id: 100 }, player: { basic_info: { lv: 50 } }, tasks: [], taskRecords: [] }
    assert.equal(row.appearCond, '2012#106010#151#148')
    assert.ok(graph.nodes.get(151).nextNodeIdList.includes(148))
    assert.equal(worldCondition(row.appearCond, state), false)
    const task = { task_id: 106010, nodes: [makeNode(graph, 151, state)], finish_nodes: [] }
    state.tasks.push(task)
    assert.equal(worldCondition(row.appearCond, state), true)
    assert.equal(worldSearchVisible(row, undefined, state), true)
    task.nodes = [makeNode(graph, 148, state)]
    task.finish_nodes.push(151)
    assert.equal(worldCondition(row.appearCond, state), true, 'the end node remains inside the range while executing')
    task.nodes = [makeNode(graph, graph.nodes.get(148).nextNodeIdList[0], state)]
    task.finish_nodes.push(148)
    assert.equal(worldSearchVisible(row, undefined, state), false)
    state.tasks = []
    state.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
    assert.equal(worldCondition(row.appearCond, state), false, 'a completed task is not an active task range')
    assert.throws(
        () => worldCondition('2012#106010#151', state),
        (error) => error.code === ErrorCode.GameConfig,
    )
})
