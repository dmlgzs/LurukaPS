import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { AccountBans } from '../src/account-bans.js'
import { ErrorCode } from '../src/error-codes.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

test('panel bans refuse entry with the client notice, expel online players and are lifted by unban or expiry', async (t) => {
    const key = 'admin-ban-test-only-administrator-key'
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
    const name = 'admin-ban-player',
        id = server.store.login(name, (id, open) => seedPlayer(server.game.tables, id, open, { mode: 'normal' })).id
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const setBan = async (ban, requestId = randomUUID()) => {
        const body = JSON.stringify({ playerId: id, requestId, ban })
        const response = await fetch(origin + '/api/admin/ban', { method: 'POST', headers, body })
        return { status: response.status, data: await response.json() }
    }
    const player = async () => (await fetch(`${origin}/api/admin/players/${id}`, { headers })).json()
    const kick = server.protocol.byName.get('CSProtoKickOffline'),
        enter = server.protocol.byName.get('CSProtoEnterGame')
    const readNotice = (frame) => {
        assert.equal(frame.error, ErrorCode.Ban)
        return server.protocol.decode(kick.rsp, frame.payload)
    }
    const refused = async (reconnect) => {
        const client = await connect(),
            request = client.send('EnterGame', { open_id: name, app_version: '1.0.0', reconnect }),
            notice = readNotice(await client.wait(kick.id))
        if (!reconnect) assert.equal((await client.wait(enter.id, request.seq)).error, ErrorCode.Ban)
        const order = client.trace.filter((frame) => [kick.id, enter.id].includes(frame.id)).map((frame) => frame.id)
        assert.deepEqual(order, reconnect ? [kick.id] : [kick.id, enter.id], 'the notice precedes the failed reply')
        return { client, notice }
    }

    for (const ban of [
        { banned: true, hours: 1, reason: ' ' },
        { banned: true, hours: 1, reason: '两\n行' },
        { banned: true, hours: 1.5, reason: '理由' },
        { banned: true, hours: 0, reason: '理由' },
        { banned: true, reason: '理由' },
        { banned: true, hours: 1, until: 4102415999, reason: '理由' },
        { banned: true, until: 8.64e12 + 1, reason: '理由' },
        { banned: true, until: server.game.clock(), reason: '理由' },
        {},
    ])
        assert.equal((await setBan(ban)).status, 400, JSON.stringify(ban))
    assert.equal((await setBan({ banned: false })).status, 409)
    assert.equal((await player()).ban, null)

    // Offline ban: refused on the next entry, also when the client reconnects.
    const requestId = randomUUID(),
        first = { banned: true, hours: 24, reason: '使用外挂 {0}' }
    assert.equal((await setBan(first, requestId)).status, 200)
    assert.equal((await setBan(first, requestId)).data.repeated, true)
    assert.equal((await setBan({ ...first, hours: 1 }, requestId)).status, 409)
    const { ban } = await player()
    assert.equal(ban.reason, first.reason)
    assert.equal(ban.until, ban.createdAt + 86400)
    for (const reconnect of [false, true]) {
        const { client, notice } = await refused(reconnect)
        assert.deepEqual(
            { uid: notice.uid, uuid: String(notice.uuid), timestamp: notice.timestamp, reason: notice.reason },
            { uid: id, uuid: String(id), timestamp: ban.until, reason: first.reason },
        )
        await client.close()
    }
    assert.equal((await player()).online, false)
    assert.deepEqual(new AccountBans(server.store.db).active(id, ban.createdAt), ban, 'a restart keeps the ban')

    // An end beyond the client's uint32 seconds is kept and shown as the latest one.
    const distant = 253402300800
    assert.equal((await setBan({ banned: true, until: distant, reason: '超长封禁' })).status, 200)
    assert.equal((await player()).ban.until, distant)
    const capped = await refused(false)
    assert.equal(capped.notice.timestamp, 0xffffffff)
    await capped.client.close()

    // Lifted: the same account enters normally, then an online ban expels it.
    assert.equal((await setBan({ banned: false })).status, 200)
    const online = await connect()
    assert.equal(await online.login(name), id)
    const before = server.store.load(id).state.player.basic_info.gold
    const until = server.game.clock() + 4321,
        banned = await setBan({ banned: true, until, reason: '指定到期时间' })
    assert.equal(banned.status, 200)
    assert.equal(banned.data.mode, 'online')
    assert.equal(readNotice(await online.wait(kick.id)).timestamp, until)
    assert.equal((await player()).online, false)
    online.send('GMCommand', { command: Buffer.from('gold 5').toString('base64') })
    await once(online.socket, 'close')
    assert.equal(server.store.load(id).state.player.basic_info.gold, before, 'requests after the notice are ignored')
    await (await refused(false)).client.close()

    // Bans saved as permanent before the latest end existed keep working.
    server.store.db.prepare('UPDATE account_bans SET until=0 WHERE account_id=?').run(id)
    assert.equal(new AccountBans(server.store.db).active(id, server.game.clock()).until, 4102415999)

    // An expired ban no longer applies.
    server.game.bans.change(id, { until: server.game.clock() - 1, reason: '已过期', createdAt: 1 })
    assert.equal((await player()).ban, null)
    const kicked = await connect()
    assert.equal(await kicked.login(name), id)

    // Kicking shows the client's own prompt and leaves the account free to return.
    const kickRequest = async (requestId) => {
        const body = JSON.stringify({ playerId: id, requestId })
        const response = await fetch(origin + '/api/admin/kick', { method: 'POST', headers, body })
        return { status: response.status, data: await response.json() }
    }
    const kickId = randomUUID()
    assert.equal((await kickRequest(kickId)).status, 200)
    assert.equal((await kickRequest(kickId)).data.repeated, true)
    const frame = await kicked.wait(kick.id)
    assert.equal(frame.error, ErrorCode.KickOffMsg)
    assert.match(server.protocol.decode(kick.rsp, frame.payload).reason, /重新登录/)
    assert.equal((await player()).online, false)
    assert.equal((await kickRequest(randomUUID())).status, 409)
    assert.equal(await (await connect()).login(name), id)
    const records = await (await fetch(origin + '/api/admin/operations', { headers })).json()
    assert.deepEqual(
        records.items.map((row) => row.command),
        ['kick', 'ban', 'unban', 'ban', 'ban'],
    )
})
