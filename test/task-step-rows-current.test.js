import test from 'node:test'
import assert from 'node:assert/strict'
import { taskStepRows } from '../src/task-step-rows.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('task step views preserve all rows and source order without caching reward eligibility or rescanning a warm task', () => {
    let reads = 0,
        source = [
            { id: 3, taskId: 1, nodeId: 8, reward: 0, desc: 'first' },
            { id: 1, taskId: 2, nodeId: 8, reward: 55 },
            { id: 2, taskId: 1, nodeId: 8, reward: 99, desc: 'second' },
        ]
    for (const row of source) {
        const id = row.taskId
        Object.defineProperty(row, 'taskId', {
            enumerable: true,
            get: () => {
                reads++
                return id
            },
        })
    }
    const tables = {
            get(name) {
                assert.equal(name, 'task_step')
                return source
            },
        },
        first = taskStepRows(tables, 1)
    assert.deepEqual(
        first.map((row) => row.id),
        [3, 2],
    )
    assert.equal(reads, source.length)
    assert(Object.isFrozen(first))
    assert.throws(() => first.reverse(), TypeError)
    assert.equal(taskStepRows(tables, 1), first)
    assert.equal(reads, source.length, 'a warm task does not scan unrelated configuration rows')
    assert.deepEqual(
        taskStepRows(tables, 2).map((row) => row.id),
        [1],
    )
    assert.equal(reads, source.length, 'a different task reuses the same pass')
    source[0].reward = 77
    assert.deepEqual(
        taskStepRows(tables, 1)
            .filter((row) => row.reward)
            .map((row) => row.reward),
        [77, 99],
    )
    source.push({ id: 4, taskId: 1, nodeId: 9, reward: 88 })
    assert.deepEqual(
        taskStepRows(tables, 1).map((row) => row.id),
        [3, 2, 4],
    )
    source = [{ id: 9, taskId: 1, nodeId: 7, reward: 42 }]
    assert.deepEqual(
        taskStepRows(tables, 1).map((row) => row.id),
        [9],
    )
    assert.equal(taskStepRows(tables, '1').length, 0, 'task identity keeps the original strict comparison')
    assert.equal(taskStepRows(tables, 999).length, 0)
})

test('current task step grouping retains zero-reward duplicate node descriptions and the authored reward sequence', () => {
    const tables = new Tables(configuration().tables),
        rows = tables.get('task_step'),
        task = 100036,
        matching = rows.filter((row) => row.taskId === task),
        reward = rows.find((row) => row.reward)
    assert(
        matching.filter((row) => row.nodeId === 4).length > 1,
        'current data contains repeated descriptive node rows',
    )
    assert.deepEqual(taskStepRows(tables, task), matching)
    assert(reward)
    assert.deepEqual(
        taskStepRows(tables, reward.taskId).filter((row) => row.nodeId === reward.nodeId && row.reward),
        rows.filter((row) => row.taskId === reward.taskId && row.nodeId === reward.nodeId && row.reward),
    )
    assert.equal(taskStepRows(tables, task)[0], matching[0], 'definitions are referenced, not copied into player state')
})
