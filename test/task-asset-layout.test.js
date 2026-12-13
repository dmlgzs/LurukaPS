import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { base, configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { TaskGraphs } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'

const graphData = (id) => ({
    taskId: id,
    endNodeId: 2,
    nodes: [{ __type_TaskBaseNodeData: { id: 1, nodeType: 10 } }, { __type_TaskBaseNodeData: { id: 2, nodeType: 90 } }],
})
test('current exported ast_ task assets load from the current 1.0 directory', () => {
    const tables = new Tables(configuration().tables)
    for (const id of [106001, 106002]) {
        const graph = new TaskGraphs(tables).get(id)
        assert(graph.nodes.has(graph.start))
        assert(graph.nodes.has(graph.end))
        assert.equal(graph.config.id, id)
    }
})

test('legacy names remain directory-local and a malformed current asset cannot fall back', () => {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const root = fs.mkdtempSync(path.join(base, 'data/task-asset-layout-'))
    const tables = { find: () => ({ id: 123 }), get: () => [] }
    try {
        fs.writeFileSync(path.join(root, 'task_client_123.json'), JSON.stringify(graphData(123)))
        assert.equal(new TaskGraphs(tables, root).get(123).start, 1)
        fs.writeFileSync(path.join(root, 'ast_task_client_123.json'), '{')
        assert.throws(() => new TaskGraphs(tables, root).get(123), SyntaxError)
        fs.writeFileSync(path.join(root, 'ast_task_client_123.json'), JSON.stringify(graphData(456)))
        assert.throws(
            () => new TaskGraphs(tables, root).get(123),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.throws(
            () => new TaskGraphs(tables, root).get(999),
            (error) => error.code === ErrorCode.TaskConfFail,
        )
    } finally {
        for (const file of fs.readdirSync(root)) fs.unlinkSync(path.join(root, file))
        fs.rmdirSync(root)
    }
})

test('task source sharing isolates readers and Tables and rechecks files on a fresh lookup', (t) => {
    const root = fs.mkdtempSync(path.join(base, 'data/task-asset-cache-'))
    const file = path.join(root, 'ast_task_client_123.json')
    const config = { id: 123, values: [1] }
    const tables = { find: () => config, get: () => [] }
    const save = (value) => fs.writeFileSync(file, JSON.stringify({ ...graphData(123), openReqContent: [{ value }] }))
    const read = fs.readFileSync
    let reads = 0,
        stats = 0
    const stat = fs.statSync
    t.mock.method(fs, 'readFileSync', function (name, ...args) {
        if (name === file) reads++
        return read(name, ...args)
    })
    t.mock.method(fs, 'statSync', function (name, ...args) {
        if (name === file) stats++
        return stat(name, ...args)
    })
    try {
        save(1)
        const first = new TaskGraphs(tables, root)
        const a = first.get(123)
        a.nodes.get(1).nodeType = 99
        a.nodes.delete(2)
        a.requirements[0].value = 9
        a.config.values[0] = 8
        assert.equal(first.get(123), a)
        const b = new TaskGraphs(tables, root).get(123)
        assert.equal(b.nodes.get(1).nodeType, 10)
        assert(b.nodes.has(2))
        assert.equal(b.requirements[0].value, 1)
        assert.equal(b.config.values[0], 1)
        assert.equal(reads, 1)
        assert.equal(stats, 2)
        new TaskGraphs({ ...tables }, root).get(123)
        assert.equal(reads, 2)
        save(1111)
        first.cache.clear()
        assert.equal(first.get(123).requirements[0].value, 1111)
        assert.equal(reads, 3)
        fs.writeFileSync(file, '{')
        assert.throws(() => new TaskGraphs(tables, root).get(123), SyntaxError)
        fs.unlinkSync(file)
        assert.throws(
            () => new TaskGraphs(tables, root).get(123),
            (e) => e.code === ErrorCode.TaskConfFail,
        )
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file)
        fs.rmdirSync(root)
    }
})
