import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-tasks-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'rewards.jsonl')
const [{ configuration }, { startServer }, { seedPlayer }, { connectObtClient }, { taskUnlocked }, { taskFlowNodes }] =
    await Promise.all([
        import('../src/config.js'),
        import('../src/server.js'),
        import('../src/player.js'),
        import('./helpers/obt-tcp-client.js'),
        import('../src/tasks.js'),
        import('../src/admin-tasks.js'),
    ])
const key = 'task-manager-only-test-admin-key-2026'
async function fixture(database = ':memory:') {
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database,
            diagnosticsFile: '',
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey: key,
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const login = await fetch(origin + '/api/admin/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body, extra = {}) => {
        const r = await fetch(origin + '/api/admin/' + route, {
            method: body ? 'POST' : 'GET',
            headers: {
                origin,
                cookie,
                'content-type': 'application/json',
                'x-csrf-token': csrf,
                connection: 'close',
                ...extra,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        })
        return { status: r.status, data: await r.json() }
    }
    const id = server.store.login('task-manager-test', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    return {
        server,
        id,
        request,
        list: () => request(`players/${id}/tasks`),
        detail: (taskId) => request(`players/${id}/tasks?taskId=${taskId}`),
        preview: async (operation) =>
            request(`players/${id}/task-preview`, {
                version: (await request(`players/${id}/tasks`)).data.version,
                operation,
            }),
        commit: (token, requestId = randomUUID()) =>
            request(`players/${id}/account-commit`, { token, requestId, confirmed: true }),
    }
}
test('task display follows branch order, defers shared joins, retains disconnected nodes and terminates cycles', () => {
    const graph = (rows) => ({
        start: 1,
        nodes: new Map(rows.map(([id, nextNodeIdList]) => [id, { id, nextNodeIdList }])),
    })
    const branch = graph([
        [2, []],
        [4, [2]],
        [1, [90, 4, 4]],
        [90, [70]],
        [70, [2]],
        [99, []],
    ])
    const ordered = taskFlowNodes(branch)
    assert.deepEqual(
        ordered.map((r) => r.id),
        [1, 90, 70, 4, 2, 99],
    )
    assert.equal(ordered.at(-1).reachable, false)
    assert(ordered.slice(0, -1).every((r) => r.reachable))
    assert.equal(branch.nodes.get(1).reachable, undefined)
    assert.deepEqual(
        taskFlowNodes(
            graph([
                [2, []],
                [3, [9, 2]],
                [9, [3]],
                [1, [9]],
            ]),
        ).map((r) => r.id),
        [1, 9, 3, 2],
    )
})

test('all current main and branch tasks include unaccepted entries; authentication and CSRF still gate writes', async () => {
    const f = await fixture()
    try {
        assert.equal((await f.request(`players/${f.id}/tasks`, undefined, { cookie: '' })).status, 401)
        for (const [id, type] of [
            [102010, 1],
            [202005, 2],
        ]) {
            const r = await f.detail(id)
            assert.equal(r.status, 200)
            assert.equal(r.data.item.type, type)
            assert.equal(r.data.item.status, 'unaccepted')
            assert(r.data.item.nodes.length > 0)
            const nodes = r.data.item.nodes
            if (id === 102010) {
                assert.deepEqual(
                    nodes.slice(0, 4).map((r) => r.id),
                    [1, 32, 4, 18],
                )
                assert.equal(nodes.filter((r) => r.reachable).at(-1).id, 2)
                assert.deepEqual(
                    nodes.filter((r) => !r.reachable).map((r) => r.id),
                    [27, 28, 29, 35],
                )
            } else
                assert.deepEqual(
                    nodes.map((r) => r.id),
                    [1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 2],
                )
        }
        const list = await f.request(`players/${f.id}/tasks?type=2&status=unaccepted&q=202005`)
        assert.equal(list.data.items[0].id, 202005)
        assert.equal((await f.request(`players/${f.id}/task-preview`, {}, { 'x-csrf-token': 'bad' })).status, 403)
        assert.equal((await f.detail(999999999)).status, 404)
    } finally {
        await f.server.close()
    }
})
test('main tasks reverse their prerequisite chain across statuses and pages, with active tasks first', async () => {
    const f = await fixture()
    try {
        f.server.store.transact(f.id, 0, (s) => {
            s.tasks = s.tasks.filter((t) => f.server.game.tables.find('task', t.task_id)?.type !== 1)
            for (const task_id of [106013, 102010])
                s.tasks.push({ task_id, nodes: [], finish_nodes: [], reward_nodes: [], client_trace: false })
            ;(s.taskRecords ??= []).push({ task_id: 102035, count: 1, time: 1 })
        })
        const before = structuredClone(f.server.store.load(f.id).state)
        const first = await f.request(`players/${f.id}/tasks?type=1`),
            second = await f.request(`players/${f.id}/tasks?type=1&page=2`)
        assert.equal(first.status, 200)
        assert.equal(first.data.total, 28)
        assert.equal(first.data.items.length, 20)
        const rows = [...first.data.items, ...second.data.items],
            ids = rows.map((r) => r.id)
        assert.deepEqual(ids.slice(0, 4), [102010, 106013, 102035, 102030])
        assert.deepEqual(ids.slice(-4), [106002, 106004, 106001, 106003])
        assert.equal(rows.at(-1).name, '序章 星轨起始之迹')
        assert.equal(rows[2].status, 'completed')
        assert.equal(rows[3].status, 'unaccepted')
        for (const [later, earlier] of [
            [102030, 102025],
            [106027, 106017],
            [106014, 996001],
            [996001, 106012],
        ])
            assert(ids.indexOf(later) < ids.indexOf(earlier), `${later} must precede ${earlier} in reverse flow order`)
        assert.equal(new Set(ids).size, 28)
        const filtered = await f.request(`players/${f.id}/tasks?type=1&q=1020`)
        assert.deepEqual(
            filtered.data.items.map((r) => r.id),
            [102010, 102035, 102030, 102025, 102019, 102015],
        )
        const branch = await f.request(`players/${f.id}/tasks?type=2`)
        assert.deepEqual(
            branch.data.items.map((r) => r.id),
            branch.data.items.map((r) => r.id).sort((a, b) => a - b),
        )
        assert.deepEqual(f.server.store.load(f.id).state, before)
    } finally {
        await f.server.close()
    }
})

test('flow and goal edits persist to normal login; completion and reset do not register rewards or alter original receipts', async () => {
    const database = path.join(dir, 'tasks.sqlite')
    let f = await fixture(database),
        client
    try {
        f.server.store.transact(f.id, 0, (s) => {
            s.taskFinishReceipts = { '202005:0': [] }
        })
        const before = f.server.store.load(f.id).state,
            tables = f.server.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
        const preview = await f.preview({
            taskId: 102010,
            status: 'active',
            activeNodes: [6],
            finishedNodes: [1],
            goals: [{ nodeId: 6, index: 0, value: 1 }],
            trace: true,
        })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert(preview.data.rollbackBackup)
        const requestId = randomUUID()
        assert.equal((await f.commit(preview.data.token, requestId)).status, 200)
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        const ordered = (await f.detail(102010)).data.item.nodes
        assert.equal(ordered[0].id, 1)
        assert.equal(ordered.find((r) => r.id === 6).state, 'active')
        let saved = f.server.store.load(f.id).state
        assert.equal(saved.tasks.find((t) => t.task_id === 102010).nodes[0].node_values[0], 1)
        assert.equal(saved.adminTaskControls, undefined)
        assert.deepEqual(saved.taskFinishReceipts, before.taskFinishReceipts)
        const reset = await f.preview({ taskId: 202005, status: 'completed' })
        assert.equal(reset.status, 200)
        assert.equal((await f.commit(reset.data.token)).status, 200)
        assert.equal(f.server.store.load(f.id).state.player.basic_info.gold, before.player.basic_info.gold)
        assert.deepEqual(f.server.store.load(f.id).state.taskFinishReceipts, before.taskFinishReceipts)
        const clear = await f.preview({ taskId: 202005, status: 'unaccepted' })
        assert.equal((await f.commit(clear.data.token)).status, 200)
        assert.equal((await f.detail(202005)).data.item.status, 'unaccepted')
        assert.deepEqual(
            f.server.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(),
            tables,
        )
        await f.server.close()
        f = await fixture(database)
        client = await connectObtClient(f.server)
        await client.login('task-manager-test')
        saved = f.server.store.load(f.id).state
        assert.equal(saved.tasks.find((t) => t.task_id === 102010).nodes.find((n) => n.node_id === 6).node_values[0], 1)
        const frame = client.trace.find((p) => p.id === f.server.protocol.byName.get('CSProtoTaskSync').id)
        assert(frame)
        const sync = f.server.protocol.decode(f.server.protocol.byId.get(frame.id).rsp, frame.payload)
        assert(sync.tasks.some((t) => t.task_id === 102010))
        assert(!sync.task_records.some((t) => t.task_id === 202005))
        assert(sync.del_task_records.includes(202005))
        assert(saved.taskRecords.some((t) => t.task_id === 202005 && t.count === 0))
        assert.equal((await f.preview({ taskId: 102010, status: 'completed' })).status, 409)
        await client.close()
        client = null
        const epoch = saved.taskEpochs[102010],
            release = await f.preview({ taskId: 102010, release: true })
        assert.equal(release.status, 200, JSON.stringify(release.data))
        assert.equal((await f.commit(release.data.token)).status, 200)
        const released = f.server.store.load(f.id).state
        assert.equal(released.taskEpochs[102010], epoch)
        assert.equal(
            released.tasks.find((t) => t.task_id === 102010).nodes.find((n) => n.node_id === 6).node_values[0],
            0,
        )
    } finally {
        await client?.close()
        await f.server.close()
    }
})
test('invalid nodes, stale previews and failed commits leave all task state intact; original acceptance rules remain in use', async () => {
    const f = await fixture()
    try {
        const before = f.server.store.load(f.id).state
        const bad = await f.preview({ taskId: 102010, status: 'active', activeNodes: [9999999], finishedNodes: [] })
        assert.equal(bad.status, 400)
        assert.deepEqual(f.server.store.load(f.id).state, before)
        const auditCount = f.server.store.db.prepare('SELECT COUNT(*) AS n FROM admin_operations').get().n
        for (const activeNodes of [[], [6, 7]]) {
            const invalid = await f.preview({ taskId: 102010, status: 'active', activeNodes, finishedNodes: [1] })
            assert.equal(invalid.status, 400)
            assert.match(invalid.data.message, /只能选择一个“当前节点”/)
            assert.deepEqual(f.server.store.load(f.id).state, before)
        }
        assert.equal(f.server.store.db.prepare('SELECT COUNT(*) AS n FROM admin_operations').get().n, auditCount)
        const stale = await f.preview({ taskId: 102010, status: 'completed' })
        f.server.store.transact(
            f.id,
            0,
            (s) => {
                s.player.basic_info.gold = 9
            },
            { defer: true },
        )
        assert.equal((await f.commit(stale.data.token)).status, 409)
        const preview = await f.preview({ taskId: 102010, status: 'completed' }),
            original = f.server.store.load(f.id).state
        f.server.store.db.exec(
            "CREATE TRIGGER reject_task BEFORE INSERT ON admin_operations BEGIN SELECT RAISE(ABORT,'fail'); END",
        )
        assert.equal((await f.commit(preview.data.token)).status, 500)
        assert.deepEqual(f.server.store.load(f.id).state, original)
        assert(f.server.store.pending.has(f.id))
        f.server.store.db.exec('DROP TRIGGER reject_task')
        assert.equal((await f.commit(preview.data.token)).status, 200)
        const unaccept = await f.preview({ taskId: 102010, status: 'unaccepted' })
        assert.equal((await f.commit(unaccept.data.token)).status, 200)
        const state = f.server.store.load(f.id).state,
            graph = f.server.admin.accounts.tasks.graphs.get(102010)
        assert.equal(state.adminTaskControls, undefined)
        assert.equal(taskUnlocked(graph, state), false)
    } finally {
        await f.server.close()
    }
})
