import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { ErrorCode } from '../src/error-codes.js'
import { Maintenance } from '../src/maintenance.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

test('panel maintenance expels everyone, refuses entry with the client notice and ends by time or by hand', async (t) => {
    const key = 'admin-maintenance-test-only-administrator-key'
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
    const connect = async () => {
        clients.push(await connectObtClient(server))
        return clients.at(-1)
    }
    t.after(async () => {
        for (const client of clients) await client.close()
        await server.close()
    })
    const { game, protocol } = server,
        { clock } = game
    let shift = 0
    game.clock = () => clock() + shift
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const set = async (maintenance, requestId = randomUUID()) => {
        const body = JSON.stringify({ requestId, maintenance })
        const response = await fetch(origin + '/api/admin/maintenance', { method: 'POST', headers, body })
        return { status: response.status, data: await response.json() }
    }
    const overview = async () => (await fetch(origin + '/api/admin/overview', { headers })).json()
    // What the client reads before it connects.
    const listed = async (path) => {
        const response = await fetch(`http://127.0.0.1:${server.web.address().port}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        })
        return (await response.json()).data.serverSlots.releaseServer.serverInfo[0].state
    }
    const kick = protocol.byName.get('CSProtoKickOffline'),
        enter = protocol.byName.get('CSProtoEnterGame')
    const refused = async (name, reconnect = false) => {
        const client = await connect(),
            request = client.send('EnterGame', { open_id: name, app_version: '1.0.0', reconnect })
        assert.equal((await client.wait(kick.id)).error, ErrorCode.KickByGM)
        if (!reconnect) assert.equal((await client.wait(enter.id, request.seq)).error, ErrorCode.KickByGM)
        await client.close()
    }
    const accounts = () => server.store.db.prepare('SELECT count(*) AS n FROM accounts').get().n

    for (const input of [
        {},
        { enabled: 1 },
        { enabled: true, minutes: 0 },
        { enabled: true, minutes: 1.5 },
        { enabled: true, minutes: 5, until: 4102415999 },
        { enabled: true, until: game.clock() },
    ])
        assert.equal((await set(input)).status, 400, JSON.stringify(input))
    assert.equal((await set({ enabled: false })).status, 409)
    assert.equal(await listed('/version/client/patchV1'), 0)

    const online = [await connect(), await connect()]
    for (const [index, client] of online.entries()) await client.login('maintenance-' + index)
    assert.equal((await overview()).online, 2)
    const requestId = randomUUID(),
        started = await set({ enabled: true, minutes: 10 }, requestId)
    assert.equal(started.status, 200, JSON.stringify(started.data))
    assert.match(started.data.message, /2 位在线玩家已下线/)
    assert.equal((await set({ enabled: true, minutes: 10 }, requestId)).data.repeated, true)
    for (const client of online) assert.equal((await client.wait(kick.id)).error, ErrorCode.KickByGM)
    const during = await overview()
    assert.deepEqual([during.online, during.maintenance.until], [0, during.maintenance.startedAt + 600])

    // Refused before and after connecting; a new account is not even created.
    for (const path of ['/version/client/patchV1', '/version/client/v1_0/patch']) assert.equal(await listed(path), 1)
    const known = accounts()
    await refused('maintenance-0')
    await refused('maintenance-0', true)
    await refused('maintenance-new')
    assert.equal(accounts(), known)

    // A restart keeps it; the end can be changed and then passes by itself.
    assert.deepEqual(new Maintenance(server.store.db).active(game.clock()), during.maintenance)
    const until = game.clock() + 1000
    assert.equal((await set({ enabled: true, until })).status, 200)
    assert.deepEqual((await overview()).maintenance, { until, startedAt: during.maintenance.startedAt })
    shift = 1001
    assert.equal((await overview()).maintenance, null)
    assert.equal(await listed('/version/client/patchV1'), 0)
    const returned = await connect()
    await returned.login('maintenance-0')

    // Without an end it lasts until it is ended by hand.
    assert.equal((await set({ enabled: true })).status, 200)
    assert.equal((await returned.wait(kick.id)).error, ErrorCode.KickByGM)
    shift += 86400 * 365
    await refused('maintenance-1')
    assert.equal((await set({ enabled: false })).status, 200)
    await (await connect()).login('maintenance-1')
    const records = await (await fetch(origin + '/api/admin/operations', { headers })).json()
    assert.deepEqual(
        records.items.map((row) => row.command.replace('maintenance-', '')),
        ['end', 'start', 'edit', 'start'],
    )
})
