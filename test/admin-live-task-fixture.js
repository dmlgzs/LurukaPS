import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

export async function liveTaskFixture() {
    const adminKey = 'isolated-live-task-test-only-admin-key'
    const server = await startServer(
        {
            ...configuration(),
            database: ':memory:',
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey,
            diagnosticsFile: '',
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const taskId = 402001,
        graph = new TaskGraphs(server.game.tables).get(taskId)
    // A trusted leaf checkpoint using current task metadata; no prologue or
    // complete chapter replay and no user save is read or changed.
    const id = server.store.login('live-task-checkpoint', (id, open) => {
        const state = seedPlayer(server.game.tables, id, open, { mode: 'normal' })
        qualifyCurrentCombatWorld(server.game.tables, state)
        state.player.basic_info.lv = Math.max(13, state.player.basic_info.lv)
        acceptTask(graph, state, server.game.clock(), [3])
        return state
    }).id
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const login = await fetch(origin + '/api/admin/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key: adminKey }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { origin, cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', connection: 'close' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    const player = (route, body) => request(`players/${id}/${route}`, body)
    let client = await connectObtClient(server)
    try {
        await client.login('live-task-checkpoint')
        client.send('MapLoadFinish') // Current 9151 is a notification without an ACK.
        await client.barrier()
    } catch (error) {
        await client.close()
        await server.close()
        throw error
    }
    return {
        server,
        get client() {
            return client
        },
        id,
        taskId,
        graph,
        origin,
        adminKey,
        player,
        state: () => server.store.load(id).state,
        task: () => server.store.load(id).state.tasks.find((task) => task.task_id === taskId),
        edit: (fn) => server.store.transact(id, 0, fn, { defer: true }),
        detail: () => player(`tasks?taskId=${taskId}`),
        reconnect: async () => {
            await client.close()
            client = await connectObtClient(server)
            await client.login('live-task-checkpoint')
            client.send('MapLoadFinish')
            await client.barrier()
        },
        preview: async (operation) =>
            player('task-preview', { version: (await player(`tasks?taskId=${taskId}`)).data.version, operation }),
        commit: (token, requestId = randomUUID()) => player('account-commit', { token, requestId, confirmed: true }),
        syncs: (start) =>
            client.trace
                .slice(start)
                .filter((frame) => frame.id === server.protocol.byName.get('CSProtoTaskSync').id)
                .map((frame) => server.protocol.decode(server.protocol.byId.get(frame.id).rsp, frame.payload)),
        close: async () => {
            await client.close()
            await server.close()
        },
    }
}
