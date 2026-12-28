import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { GiftCodeStatus } from '../src/gift-codes.js'
import { ManagedGiftCodes } from '../src/managed-gift-codes.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

test('panel gift codes are redeemable at once, follow edits and switching off, and pay each account once', async (t) => {
    const key = 'admin-gift-code-test-only-administrator-key'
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
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const save = async (body, requestId = randomUUID()) => {
        const response = await fetch(origin + '/api/admin/gift-code', {
            method: 'POST',
            headers,
            body: JSON.stringify({ requestId, ...body }),
        })
        return { status: response.status, data: await response.json() }
    }
    const list = async (query = '') =>
        (await fetch(`${origin}/api/admin/gift-codes?q=${encodeURIComponent(query)}`, { headers })).json()
    const join = async (name) => {
        const client = await connectObtClient(server)
        clients.push(client)
        const id = await client.login(name)
        const notice = server.protocol.byName.get('CSProtoExchangeGiftCodeNtf')
        return {
            state: () => server.store.load(id).state,
            redeem: async (code) => {
                client.send('ExchangeGiftCode', { code })
                return server.protocol.decode(notice.rsp, (await client.wait(notice.id)).payload).status_code ?? 0
            },
        }
    }
    const now = server.game.clock()
    const giftCode = {
        code: 'Panel-2026',
        sender: '系统',
        title: '兑换奖励',
        content: '',
        days: 7,
        attachments: [{ type: 10, id: 2, count: 100 }],
    }
    for (const change of [
        { code: '' },
        { code: 'A'.repeat(21) },
        { code: 'has space' },
        { code: 'zero\u200bwidth' },
        { attachments: [] },
        { attachments: [{ type: 10, id: 2, count: 0 }] },
        { attachments: [{ type: 10, id: 999999, count: 1 }] },
        { title: '' },
        { minimumLevel: 9999 },
        { startsAt: now + 10, endsAt: now + 10 },
        { endsAt: now - 1 },
        { endsAt: 0x100000000 },
        { maxRedemptions: -1 },
        { maxRedemptions: 1.5 },
    ])
        assert.equal((await save({ giftCode: { ...giftCode, ...change } })).status, 400, JSON.stringify(change))
    for (const body of [{}, { enabled: true }, { id: 'x', revision: 1 }, { giftCode, enabled: true }])
        assert.equal((await save(body)).status, 400, JSON.stringify(body))
    assert.equal((await list()).total, 0)

    // Both players are connected before the code exists: no restart or relogin.
    const first = await join('gift-panel-first'),
        second = await join('gift-panel-second')
    assert.equal(await first.redeem(giftCode.code), GiftCodeStatus.Unknown)
    const requestId = randomUUID()
    assert.equal((await save({ giftCode }, requestId)).status, 200)
    assert.equal((await save({ giftCode }, requestId)).data.repeated, true)
    assert.equal((await save({ giftCode: { ...giftCode, days: 1 } }, requestId)).status, 409)
    assert.equal((await save({ giftCode })).status, 409, 'the same code cannot be added twice')
    const [row] = (await list('panel')).items
    assert.equal(row.status, 'active')
    assert.equal(row.days, 7)
    assert.deepEqual(
        row.attachments.map(({ type, id, count }) => ({ type, id, count })),
        giftCode.attachments,
    )
    const mails = first.state().mail.length
    assert.equal(await first.redeem(giftCode.code.toLowerCase()), GiftCodeStatus.Unknown)
    assert.equal(await first.redeem(giftCode.code), GiftCodeStatus.Success)
    const mail = first.state().mail.at(-1)
    assert.equal(first.state().mail.length, mails + 1)
    assert.equal(Buffer.from(mail.title, 'base64').toString(), giftCode.title)
    assert.equal(mail.effecttm, 7 * 86400)
    assert.deepEqual(mail.reward.rewards, [{ itemtype: 10, itemid: 2, itemnum: 100 }])

    assert.deepEqual(
        (await list()).items.map((item) => [item.redeemed, item.maxRedemptions, item.status]),
        [[1, 0, 'active']],
    )

    // Switched off: others are refused, the earlier claim is still reported as used.
    assert.equal((await save({ id: row.id, revision: 1, enabled: false })).status, 200)
    assert.equal((await save({ id: row.id, revision: 1, enabled: true })).status, 409, 'stale revision')
    assert.equal((await list()).items[0].status, 'disabled')
    assert.equal(await second.redeem(giftCode.code), GiftCodeStatus.Expired)
    assert.equal(await first.redeem(giftCode.code), GiftCodeStatus.AlreadyUsed)

    // Edits keep it off until enabled, and apply to later redemptions only.
    const edited = { ...giftCode, attachments: [{ type: 10, id: 2, count: 5 }], startsAt: now + 3600 }
    assert.equal((await save({ id: row.id, revision: 2, giftCode: { ...edited, code: 'Other' } })).status, 400)
    assert.equal((await save({ id: row.id, revision: 2, giftCode: edited })).status, 200)
    assert.equal((await list()).items[0].status, 'disabled')
    assert.equal((await save({ id: row.id, revision: 3, enabled: true })).status, 200)
    assert.equal((await list()).items[0].status, 'pending')
    assert.equal(await second.redeem(giftCode.code), GiftCodeStatus.ConditionsNotMet)
    const ended = { ...edited, startsAt: 0, endsAt: now - 1 }
    assert.equal((await save({ id: row.id, revision: 4, giftCode: ended })).status, 200)
    assert.equal((await list()).items[0].status, 'expired')
    assert.equal(await second.redeem(giftCode.code), GiftCodeStatus.Expired)
    assert.equal((await save({ id: row.id, revision: 5, giftCode: { ...edited, startsAt: 0 } })).status, 200)
    assert.equal(await first.redeem(giftCode.code), GiftCodeStatus.AlreadyUsed)
    assert.equal(await second.redeem(giftCode.code), GiftCodeStatus.Success)
    assert.equal(second.state().mail.at(-1).reward.rewards[0].itemnum, 5)

    // A server-wide limit counts successful redemptions only, and raising it reopens the code.
    const third = await join('gift-panel-third'),
        limited = { ...giftCode, code: 'Limited', maxRedemptions: 1 }
    assert.equal((await save({ giftCode: limited })).status, 200)
    const limits = async () => {
        const [item] = (await list('limited')).items
        return [item.redeemed, item.maxRedemptions, item.status, item.revision]
    }
    const { encode } = server.protocol,
        delta = server.protocol.byName.get('SCProtoMailboxDelta')
    server.protocol.encode = function (name, value) {
        if (name === delta.rsp) throw Error('gift-code limit rollback')
        return encode.call(this, name, value)
    }
    await assert.rejects(third.redeem(limited.code))
    server.protocol.encode = encode
    assert.deepEqual(await limits(), [0, 1, 'active', 1], 'a failed redemption takes no place')
    assert.equal(await first.redeem(limited.code), GiftCodeStatus.Success)
    assert.deepEqual(await limits(), [1, 1, 'full', 1])
    assert.equal(await second.redeem(limited.code), GiftCodeStatus.AlreadyUsed)
    const { id } = (await list('limited')).items[0]
    assert.equal((await save({ id, revision: 1, giftCode: { ...limited, maxRedemptions: 2 } })).status, 200)
    assert.equal(await second.redeem(limited.code), GiftCodeStatus.Success)
    assert.deepEqual(await limits(), [2, 2, 'full', 2])

    // A restart reads the same codes and counts back.
    const reopened = new ManagedGiftCodes(server.store.db)
    assert.deepEqual(reopened.list(), server.game.giftCodes.managed.list())
    assert.equal(reopened.redeemed(id), 2)
    const records = await (await fetch(origin + '/api/admin/operations', { headers })).json()
    assert.deepEqual(
        records.items.map((item) => item.command.replace('gift-code-', '')),
        ['edit', 'add', 'edit', 'edit', 'enable', 'edit', 'disable', 'add'],
    )
})
