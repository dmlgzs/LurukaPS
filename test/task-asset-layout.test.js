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
        assert.throws(() => new TaskGraphs({ ...tables }, root).get(123), SyntaxError)
        fs.writeFileSync(path.join(root, 'ast_task_client_123.json'), JSON.stringify(graphData(456)))
        assert.throws(
            () => new TaskGraphs({ ...tables }, root).get(123),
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

test('readers share an immutable graph within one Tables instance and directory', (t) => {
    const root = fs.mkdtempSync(path.join(base, 'data/task-asset-cache-'))
    const file = path.join(root, 'ast_task_client_123.json')
    const config = { id: 123, values: [1] }
    const tables = { find: () => config, get: () => [] }
    const save = (value) => fs.writeFileSync(file, JSON.stringify({ ...graphData(123), openReqContent: [{ value }] }))
    const read = fs.readFileSync
    let reads = 0
    t.mock.method(fs, 'readFileSync', function (name, ...args) {
        if (name === file) reads++
        return read(name, ...args)
    })
    try {
        save(1)
        const a = new TaskGraphs(tables, root).get(123)
        const b = new TaskGraphs(tables, root).get(123)
        assert.equal(a, b)
        assert.equal(reads, 1)
        assert.throws(() => {
            a.nodes.get(1).nodeType = 99
        }, TypeError)
        assert.throws(() => a.nodes.delete(2), TypeError)
        assert.throws(() => a.nodes.clear(), TypeError)
        assert.throws(() => Map.prototype.set.call(a.nodes, 3, {}), TypeError)
        a.nodes.forEach((v, k, map) => assert.equal(map, a.nodes))
        assert.throws(() => {
            a.requirements[0].value = 9
        }, TypeError)
        assert.throws(() => {
            a.config.values[0] = 8
        }, TypeError)
        const copy = new Map(a.nodes)
        copy.delete(2)
        assert.equal(b.nodes.get(1).nodeType, 10)
        assert(b.nodes.has(2))
        assert.equal(b.requirements[0].value, 1)
        assert.equal(b.config.values[0], 1)
        assert(!Object.isFrozen(config.values))
        assert.notEqual(new TaskGraphs({ ...tables }, root).get(123), a)
        assert.equal(reads, 2)
        save(1111)
        assert.equal(new TaskGraphs(tables, root).get(123), a)
        assert.equal(new TaskGraphs({ ...tables }, root).get(123).requirements[0].value, 1111)
        assert.equal(reads, 3)
        fs.writeFileSync(file, '{')
        const fresh = new TaskGraphs({ ...tables }, root)
        assert.throws(() => fresh.get(123), SyntaxError)
        fs.unlinkSync(file)
        assert.throws(
            () => fresh.get(123),
            (e) => e.code === ErrorCode.TaskConfFail,
        )
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file)
        fs.rmdirSync(root)
    }
})

test('task graph retention isolates directories and evicts least recently used entries', (t) => {
    const tables = { find: (_, id) => ({ id }), get: () => [] }
    const read = fs.readFileSync
    const root = path.join(base, 'data', 'virtual-task-assets')
    t.mock.method(fs, 'readFileSync', function (file, ...args) {
        if (!String(file).startsWith(root)) return read(file, ...args)
        const id = Number(path.basename(file).match(/(\d+)\.json$/)[1])
        if (id === 129) return JSON.stringify({ ...graphData(id), note: 'x'.repeat(4 * 1024 * 1024) })
        return JSON.stringify(graphData(id))
    })
    const graphs = new TaskGraphs(tables, root)
    const first = graphs.get(1),
        second = graphs.get(2)
    for (let i = 3; i <= 128; i++) graphs.get(i)
    assert.equal(new TaskGraphs(tables, root).get(1), first)
    assert.notEqual(new TaskGraphs(tables, path.join(root, 'other')).get(1), first)
    assert.equal(graphs.get(2), second)
    assert.notEqual(new TaskGraphs(tables, root).get(2), second)
    assert.notEqual(graphs.get(129), new TaskGraphs(tables, root).get(129))
    assert.equal(graphs.get(1), first)
})
