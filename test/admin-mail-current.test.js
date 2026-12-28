import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { gmHeroRewards, gmRosterCatalogue } from '../src/gm-roster-catalogue.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

const text = (value) => Buffer.from(value, 'base64').toString('utf8')
async function fixture(t) {
    const key = 'admin-mail-test-only-administrator-key'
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
    const client = await connectObtClient(server)
    t.after(async () => {
        await client.close()
        await server.close()
    })
    const id = server.store.login('admin-mail-player', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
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
    return {
        server,
        client,
        id,
        request,
        state: () => server.store.load(id).state,
        send: (mail, expectedOnline, requestId = randomUUID()) =>
            request('mail', { playerId: id, expectedOnline, requestId, mail }),
    }
}

test('panel mail reaches an offline mailbox once and an online client immediately, and its attachments can be claimed', async (t) => {
    const { server, client, id, request, state, send } = await fixture(t),
        { tables } = server.game
    const existing = structuredClone(state().mail),
        requestId = randomUUID(),
        note = { sender: '管理员', title: '离线通知', content: '第一行\r\n第二行', days: 7 }
    const offline = await send(note, false, requestId)
    assert.equal(offline.status, 200, JSON.stringify(offline.data))
    assert.equal(offline.data.sync, 'next-login')
    const repeated = await send(note, false, requestId)
    assert.equal(repeated.data.repeated, true)
    assert.equal((await send({ ...note, title: '不同内容' }, false, requestId)).status, 409)
    assert.equal(state().mail.length, existing.length + 1)
    assert.deepEqual(state().mail.slice(0, existing.length), existing)

    assert.equal(await client.login('admin-mail-player'), id)
    const listed = (await client.call('ListMails', { list_type: 1 })).data,
        first = listed.mails.find((mail) => text(mail.title) === note.title)
    assert.equal(first.template_id, 0)
    assert.equal(text(first.sender_id), note.sender)
    assert.equal(text(first.content), '第一行\n第二行')
    assert.equal(first.expire_time, first.create_time + 7 * 86400)
    assert.equal(first.reward.rewards.length, 0)

    const before = state(),
        hero = gmHeroRewards(tables, before)[0].itemid,
        pet = gmRosterCatalogue(tables).pets[0],
        essence = tables.get('soulessence')[0].id
    const attachments = [
        { type: 10, id: 2, count: 9 },
        { type: 3, id: 300000, count: 5 },
        { type: 1, id: hero, count: 1 },
        { type: 5, id: pet, count: 2 },
        { type: 9, id: essence, count: 1 },
    ]
    const start = client.trace.length
    assert.equal((await send({ ...note, attachments }, false)).status, 409, 'Online state must match the preview')
    const online = await send({ sender: '管理员', title: '在线奖励', content: '', attachments }, true)
    assert.equal(online.status, 200, JSON.stringify(online.data))
    assert.equal(online.data.sync, 'enqueued')
    const pushed = server.protocol.byName.get('SCProtoMailboxDelta'),
        frame = await client.wait(pushed.id),
        { delta } = server.protocol.decode(pushed.rsp, frame.payload),
        mail = delta.changes.find((change) => change.mail && text(change.mail.title) === '在线奖励').mail
    assert(client.trace.length > start)
    assert.equal(delta.base_version, listed.mailbox_version)
    assert.equal(mail.expire_time, 0)
    assert.deepEqual(
        mail.reward.rewards.map(({ itemtype, itemid, itemnum }) => ({ type: itemtype, id: itemid, count: itemnum })),
        attachments,
    )
    assert.equal(state().player.basic_info.gold, before.player.basic_info.gold, 'Sending must not grant anything')
    assert.equal(state().pets.length, before.pets.length)

    const claimStart = client.trace.length
    const claimed = (
        await client.call('MailClaim', {
            selector: 1,
            mails: [{ mail_id: mail.mail_id }],
            request_id: Buffer.alloc(16, 5).toString('base64'),
        })
    ).data
    assert.equal(claimed.code, 0)
    const after = state(),
        count = (value) => value.player.sbag_infos.items.find((row) => row.itemid === 300000)?.itemnum ?? 0
    assert.equal(after.player.basic_info.gold, before.player.basic_info.gold + 9)
    assert.equal(count(after), count(before) + 5)
    assert(after.player.heros_info.heros.some((row) => row.conf_id === hero))
    assert.equal(after.pets.length, before.pets.length + 2)
    assert.equal(
        after.player.soulessence_infos.soulessences.length,
        before.player.soulessence_infos.soulessences.length + 1,
    )
    await client.barrier()
    const names = client.trace.slice(claimStart).map((packet) => server.protocol.byId.get(packet.id)?.name)
    assert(names.includes('CSProtoPetInfoSync'), 'Claimed pets must be pushed: ' + [...new Set(names)].join())

    const records = (await request('operations')).data
    assert.equal(records.items[0].command, 'mail')
    assert.equal(JSON.parse(records.items.find((row) => row.request_id === requestId).args[0]).title, note.title)
})

test('mail to all players reaches everyone once, resumes after an interruption and reports unreachable players', async (t) => {
    const { server, client, id, request, state } = await fixture(t),
        { store } = server
    const join = (name) =>
        store.login(name, (id, open) => seedPlayer(server.game.tables, id, open, { mode: 'normal' })).id
    const others = ['all-a', 'all-b', 'all-c', 'all-full'].map(join),
        full = others.at(-1),
        everyone = [id, ...others]
    const { capacity } = (await request('mail-limits')).data
    store.transact(full, 0, (saved) => {
        const sample = saved.mail[0]
        while (saved.mail.length < capacity)
            saved.mail.push({ ...structuredClone(sample), guid: String(1000 + saved.mail.length) })
    })
    assert.equal(await client.login('admin-mail-player'), id)
    const mail = { sender: '系统', title: '全员邮件', content: '正文', attachments: [{ type: 10, id: 2, count: 9 }] },
        body = { requestId: randomUUID(), mail },
        received = (player) => store.load(player).state.mail.filter((row) => text(row.title) === mail.title)

    // Stop after two players, as a server shutdown would.
    const { gm } = server.admin,
        writer = gm.mailWriter
    let writes = 0
    gm.mailWriter = function (...args) {
        if (++writes === 2) this.closing = true
        return writer.apply(this, args)
    }
    const interrupted = await request('mail-all', body)
    gm.mailWriter = writer
    gm.closing = false
    assert.equal(interrupted.status, 503)
    assert.deepEqual(
        everyone.map((player) => received(player).length),
        [1, 1, 0, 0, 0],
    )
    assert.equal((await request('operations')).data.total, 0)
    assert.equal((await request('mail-all', { ...body, mail: { ...mail, title: '换了内容' } })).status, 409)

    // Hold the run open so that the retry and the second mailing meet it in progress.
    const gate = Promise.withResolvers(),
        reached = Promise.withResolvers(),
        wait = store.afterFlush.bind(store)
    t.mock.method(store, 'afterFlush', async (operation) => {
        reached.resolve()
        await gate.promise
        return wait(operation)
    })
    const running = request('mail-all', body)
    await reached.promise
    const other = await request('mail-all', { requestId: randomUUID(), mail })
    const retry = request('mail-all', body)
    gate.resolve()
    const [first, joined] = await Promise.all([running, retry])
    const { repeated: late, ...same } = joined.data
    assert.equal(first.status, 200, JSON.stringify(first.data))
    assert.deepEqual(same, first.data)
    assert(late === undefined || late === true)
    assert.equal(other.status, 409)
    assert.deepEqual([first.data.total, first.data.sent, first.data.failed], [5, 4, 1])
    assert.match(first.data.message, new RegExp(`UID ${full}：.*邮箱已有`))
    const repeated = await request('mail-all', body)
    assert.equal(repeated.data.repeated, true)
    assert.deepEqual(
        everyone.map((player) => received(player).length),
        [1, 1, 1, 1, 0],
    )
    assert.equal(new Set(everyone.flatMap((player) => received(player).map((row) => row.guid))).size, 4)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM admin_mail_deliveries').get().n, 0)
    const records = (await request('operations')).data
    assert.equal(records.total, 1, 'One audit row covers the whole mailing')
    assert.equal(records.items[0].command, 'mail-all')

    const pushed = server.protocol.byName.get('SCProtoMailboxDelta'),
        { delta } = server.protocol.decode(pushed.rsp, (await client.wait(pushed.id)).payload),
        change = delta.changes.find((row) => row.mail && text(row.mail.title) === mail.title)
    const before = state().player.basic_info.gold
    const claimed = await client.call('MailClaim', {
        selector: 1,
        mails: [{ mail_id: change.mail.mail_id }],
        request_id: Buffer.alloc(16, 6).toString('base64'),
    })
    assert.equal(claimed.data.code, 0)
    assert.equal(state().player.basic_info.gold, before + 9)
})

test('panel mail rejects content the client cannot show and attachments that cannot be claimed', async (t) => {
    const { server, id, request, state, send } = await fixture(t)
    const limits = (await request('mail-limits')).data,
        base = { sender: '管理员', title: '标题', content: '正文' },
        count = state().mail.length
    assert.equal(limits.title, 999)
    assert.equal(limits.capacity, 1000)
    const unusable = server.game.tables.get('hero').find((row) => row.isUsable !== 1)
    for (const [change, message] of [
        [{ title: '  ' }, /标题/],
        [{ sender: '' }, /发件人/],
        [{ content: '长'.repeat(limits.content + 1) }, /正文不能超过/],
        [{ content: '点击 {url|这里|https://example.invalid}' }, /花括号/],
        [{ content: '' }, /同时为空/],
        [{ days: -1 }, /有效期/],
        [{ days: 1.5 }, /有效期/],
        [{ attachments: [{ type: 3, id: 300000, count: 0 }] }, /数量/],
        [{ attachments: [{ type: 3, id: 999999999, count: 1 }] }, /不在可发放/],
        [{ attachments: [{ type: 21, id: 1, count: 1 }] }, /不在可发放/],
        [{ attachments: [{ type: 1, id: unusable.id, count: 1 }] }, /不在可发放|不能通过邮件/],
        [{ attachments: [{ type: 10, id: 2, count: 0x80000000 }] }, /超过上限/],
        [
            {
                attachments: [
                    { type: 3, id: 300000, count: 1 },
                    { type: 3, id: 300000, count: 2 },
                ],
            },
            /重复/,
        ],
        [{ attachments: Array(limits.attachments + 1).fill({ type: 3, id: 300000, count: 1 }) }, /附件不能超过/],
    ]) {
        const result = await send({ ...base, ...change }, false)
        assert.equal(result.status, 400, JSON.stringify([change, result.data]).slice(0, 300))
        assert.match(result.data.message, message)
    }
    assert.equal(state().mail.length, count)
    server.store.transact(id, 0, (saved) => {
        const sample = saved.mail[0]
        while (saved.mail.length < limits.capacity)
            saved.mail.push({ ...structuredClone(sample), guid: String(1000 + saved.mail.length) })
    })
    const full = await send(base, false)
    assert.equal(full.status, 409)
    assert.match(full.data.message, /邮箱已有/)
    assert.equal(state().mail.length, limits.capacity)
})
