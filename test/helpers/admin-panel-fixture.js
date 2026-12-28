import { randomUUID } from 'node:crypto'
import { configuration } from '../../src/config.js'
import { startServer } from '../../src/server.js'
import { seedPlayer } from '../../src/player.js'
import { connectObtClient } from './obt-tcp-client.js'

// A local server with the panel signed in, and the save editor's read, preview
// and commit steps as one call each.
export async function adminPanelFixture(t) {
    const key = 'admin-panel-fixture-test-only-administrator-key'
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey: key,
            database: ':memory:',
            diagnosticsFile: '',
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const clients = []
    t.after(async () => {
        for (const client of clients) await client.close()
        await server.close()
    })
    const { game, store, protocol } = server
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    const commit = async (id, preview) => {
        if (preview.status !== 200) return preview
        const saved = await request(`players/${id}/account-commit`, {
            token: preview.data.token,
            confirmed: true,
            requestId: randomUUID(),
        })
        return { ...saved, summary: preview.data.summary }
    }
    return {
        server,
        request,
        commit,
        create: (name, prepare = () => {}) => {
            const { id } = store.login(name, (id, open) => seedPlayer(game.tables, id, open, { mode: 'normal' }))
            store.transact(id, 0, prepare)
            return id
        },
        state: (id) => store.load(id).state,
        join: async (name) => {
            const client = await connectObtClient(server)
            clients.push(client)
            await client.login(name)
            return client
        },
        list: async (id, kind) => (await request(`players/${id}/assets?kind=${kind}`)).data,
        item: async (id, kind, key) => (await request(`players/${id}/assets?kind=${kind}&key=${key}`)).data.item,
        // `operation` is an update's changes, or an action name such as delete.
        change: async (id, kind, key, operation) => {
            const { version } = (await request(`players/${id}/assets?kind=${kind}&key=${key}`)).data
            return commit(
                id,
                await request(`players/${id}/asset-preview`, {
                    version,
                    operation: {
                        kind,
                        key: String(key),
                        ...(typeof operation === 'string'
                            ? { action: operation }
                            : { action: 'update', changes: operation }),
                    },
                }),
            )
        },
        received: (client, name) => {
            const entry = protocol.byName.get(name)
            return client.trace
                .filter((frame) => frame.id === entry.id && !frame.error)
                .map((frame) => protocol.decode(entry.rsp, frame.payload))
        },
    }
}
