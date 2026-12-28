import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { appendAdminMail, parseAdminMail } from '../src/admin-mail.js'
import { MailOperationCode } from '../src/mailbox.js'
import { splitEquipmentMail } from '../src/mail-equipment.js'

const soul = (itemnum) => ({ itemtype: 9, itemid: 10196, itemnum })
const ornament = (itemnum) => ({ itemtype: 33, itemid: 91110111, itemnum })
const gold = { itemtype: 10, itemid: 2, itemnum: 7 }
function fixture(t) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    t.after(() => store.close())
    const now = 1796144608
    const promotion = {
        id: 'split-mail',
        code: 'TEST-SPLIT',
        starts_at: now - 1,
        ends_at: now + 10,
        minimum_level: 1,
        mail: { sender: '测试', title: '测试', content: '礼包', duration: 86400 },
        rewards: [gold, soul(4), ornament(5)],
    }
    const game = new Game(protocol, store, tables, {
        clock: () => now,
        giftCodeConfig: { schema_version: 1, mode: 'local-configured-mail', codes: [promotion] },
    })
    let session
    let seq = 0
    const call = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: ++seq,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const decode = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const login = () => {
        session = {}
        return call('EnterGame', { open_id: 'mail-equipment-current' })
    }
    login()
    const state = () => store.load(session.id).state,
        edit = (fn) => store.transact(session.id, 0, fn)
    // Reduce only the two table capacities in this fixture.
    const get = tables.get.bind(tables),
        caps = { BAG_LIMIT_ACCESSORY: 2, BAG_LIMIT_SOULESSENCE: 3 }
    const rows = get('game').map((r) => (caps[r.title] ? { ...r, value: String(caps[r.title]) } : r))
    tables.get = (name, ...args) => (name === 'game' ? rows : get(name, ...args))
    const claim = (id, n) =>
        decode(
            call('MailClaim', {
                selector: 1,
                mails: [{ mail_id: id }],
                request_id: Buffer.alloc(16, n).toString('base64'),
            }),
            5906,
        )
    return { store, state, edit, now, tables, promotion, call, decode, claim, login }
}

test('GM and 6131 split equipment by independent table caps and redeem one code once', (t) => {
    const real = new Tables(configuration().tables)
    const parts = splitEquipmentMail(real, Array.from({ length: 10 }, () => [soul(1000), ornament(1000)]).flat())
    assert.deepEqual(
        parts.map((part) =>
            [9, 33].map((type) =>
                part.filter((row) => row.itemtype === type).reduce((sum, row) => sum + row.itemnum, 0),
            ),
        ),
        [
            [5000, 3000],
            [5000, 3000],
            [0, 3000],
            [0, 1000],
        ],
    )
    const f = fixture(t)
    const input = parseAdminMail(
        f.tables,
        {
            sender: '管理员',
            title: '拆封',
            attachments: f.promotion.rewards.map(({ itemtype: type, itemid: id, itemnum: count }) => ({
                type,
                id,
                count,
            })),
        },
        () => ({ name: '附件' }),
    )
    const expected = [[gold, soul(3), ornament(2)], [soul(1), ornament(2)], [ornament(1)]]
    const full = {
        mail: Array.from(
            { length: Number(f.tables.get('game').find((r) => r.title === 'MAIL_LIMITS').value) - 2 },
            (_, i) => ({ guid: String(i + 1) }),
        ),
    }
    assert.throws(() => appendAdminMail(f.tables, full, f.store, input, f.now), /邮箱已有/)
    f.edit((s) => {
        const mails = appendAdminMail(f.tables, s, f.store, input, f.now)
        assert.deepEqual(
            mails.map((m) => m.reward.rewards),
            expected,
        )
    })
    f.call('GetMailboxSummary')
    const before = f.state().mail.length
    const redeem = () => f.call('ExchangeGiftCode', { code: f.promotion.code })
    const packets = redeem(),
        saved = f.state(),
        newMails = saved.mail.slice(before)
    assert.deepEqual(
        newMails.map((m) => m.reward.rewards),
        expected,
    )
    assert.equal(f.decode(packets, 5907).delta.changes.length, 3)
    const receipt = saved.giftCodeClaims.by_id[f.promotion.id]
    assert.deepEqual(
        [receipt.mail_guid, ...receipt.extra_mail_guids],
        newMails.map((m) => m.guid),
    )
    redeem()
    assert.equal(f.state().mail.length, before + 3)
    const first = f.claim(newMails[0].guid, 1)
    assert.equal(first.code, MailOperationCode.Ok)
    assert.equal(f.state().ornaments.length, 2)
    assert.equal(f.state().player.soulessence_infos.soulessences.length, 3)
    assert.equal(f.claim(newMails[1].guid, 2).code, MailOperationCode.ClaimCapacityFull)
    assert.equal(f.state().mail.at(-2).fetch, false)
})

test('5908 and 5906 retain oversized legacy remainders across login and retries without splitting ordinary mail', (t) => {
    const f = fixture(t),
        old = '9223372036854775900',
        ordinary = '9223372036854775901'
    f.edit((s) => {
        for (const m of s.mail) m.fetch = m.read = true
        for (const [guid, rewards] of [
            [old, [gold, soul(5)]],
            [ordinary, [gold, soul(3)]],
        ])
            s.mail.push({
                guid,
                createtm: f.now - (guid === old ? 0 : 1),
                reward: { rewards },
                fetch: false,
                read: false,
            })
    })
    const find = (id) => f.state().mail.find((m) => m.guid === id)
    const wallet = () => f.state().player.basic_info.gold
    const before = wallet()
    const first = f.claim(old, 1)
    assert.equal(first.code, MailOperationCode.Ok)
    const updated = first.delta.changes.find((c) => c.mail_id === old).mail
    assert.equal(updated.claimed, false)
    assert.deepEqual(updated.reward.rewards, [
        { ...soul(2), display_items: [], ext_context: [], exts: [], varitems: [] },
    ])
    assert.deepEqual(find(old).reward.rewards, [soul(2)])
    assert.equal(find(old).fetch, false)
    assert.equal(wallet(), before + 7)
    assert.deepEqual(f.claim(old, 1), first)
    f.edit((s) => {
        s.player.soulessence_infos.soulessences.pop()
    })
    f.login()
    assert.equal(f.claim(ordinary, 2).code, MailOperationCode.ClaimCapacityFull)
    const all = () => f.decode(f.call('StartMailClaimAll', { request_seq: '7' }), 5909)
    const partial = all()
    assert.equal(partial.summary_code, MailOperationCode.ClaimPartialCapacityFull)
    assert.deepEqual(find(old).reward.rewards, [soul(1)])
    assert.deepEqual(all(), partial)
    assert.deepEqual(find(ordinary).reward.rewards, [gold, soul(3)])
    f.edit((s) => {
        s.player.soulessence_infos.soulessences.pop()
    })
    assert.equal(f.claim(old, 3).code, MailOperationCode.Ok)
    assert.equal(find(old).fetch, true)
    assert.equal(f.claim(old, 4).code, MailOperationCode.NoClaimableReward)
    assert.equal(wallet(), before + 7)
    assert.equal(f.state().player.soulessence_infos.soulessences.length, 3)
})
