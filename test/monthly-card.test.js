import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables)
function fixture() {
    let now = 1800000000,
        seq = 1
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = {}
    const call = (name, r = {}, fixedSeq) => {
        const e = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: e.id, seq: fixedSeq ?? seq++, payload: protocol.encode(e.req, r) })
            .map((p) => ({ id: p.id, seq: p.seq, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    call('EnterGame', { open_id: 'month-card' })
    return {
        store,
        game,
        session,
        call,
        state: () => store.load(session.id).state,
        setTime: (t) => {
            now = t
        },
    }
}
const purchase = { purchase_sdk_id: 5001, buy_count: 1, product_id: 'monthly_card_1', amount: '3000' }
test('monthly notices deliver a single 5907 per boundary and renew against the new end only', () => {
    const f = fixture()
    try {
        f.call('NonMallCreatePayOrder', purchase)
        f.call('GetMailboxSummary')
        const first = f.state().monthlyCard.end_time
        const tick = (now) => {
            f.setTime(now)
            return f.game
                .tick(f.session.id, f.session)
                .filter((p) => p.id === 5907)
                .flatMap((p) =>
                    protocol
                        .decode(protocol.byId.get(p.id).rsp, p.payload)
                        .delta.changes.map((c) => c.mail.template_id),
                )
        }
        assert.deepEqual(tick(first - 3 * 86400 - 1), [])
        assert.deepEqual(tick(first - 3 * 86400), [1010])
        assert.deepEqual(tick(first - 3 * 86400 + 1), [])
        f.call('NonMallCreatePayOrder', purchase)
        const renewed = f.state().monthlyCard.end_time
        assert.deepEqual(tick(first), [])
        assert.deepEqual(tick(renewed - 3 * 86400), [1010])
        assert.deepEqual(tick(renewed), [1011])
        assert.deepEqual(tick(renewed + 1), [])
        const notices = f.state().mail.filter((m) => m.template_id)
        assert.equal(new Set(notices.map((m) => m.guid)).size, 3)
        assert(notices.every((m) => m.reward.rewards.length === 0))
    } finally {
        f.store.close()
    }
})
test('monthly notices after offline expiry skip the reminder and survive deletion and relogin', () => {
    const f = fixture()
    try {
        f.call('NonMallCreatePayOrder', purchase)
        f.setTime(f.state().monthlyCard.end_time + 1)
        const login = () =>
            f.game.dispatch(
                {},
                { id: 5001, seq: 1, payload: protocol.encode(protocol.byId.get(5001).req, { open_id: 'month-card' }) },
            )
        login()
        assert.deepEqual(
            f
                .state()
                .mail.filter((m) => m.template_id)
                .map((m) => m.template_id),
            [1011],
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.mail = state.mail.filter((m) => m.template_id !== 1011)
        })
        login()
        assert(!f.state().mail.some((m) => m.template_id === 1011))
    } finally {
        f.store.close()
    }
})
// The business day containing 1800000000 starts at 1799956800 (04:00 UTC+8).
test('monthly purchase immediately before refresh gets exactly thirty claim days', () => {
    const f = fixture()
    try {
        const reset = 1799956800 + 86400
        f.setTime(reset - 1)
        f.call('NonMallCreatePayOrder', purchase)
        const end = reset + 29 * 86400
        assert.equal(f.state().monthlyCard.end_time, end)
        f.call('MonthlyCardReward')
        assert.equal(f.state().monthlyCard.claim_until, reset)
        f.setTime(end - 1)
        f.call('MonthlyCardReward')
        assert.equal(f.state().monthlyCard.claim_until, end)
        f.setTime(end)
        assert.throws(() => f.call('MonthlyCardReward'), { code: ErrorCode.MonthlyCardNotPurchase })
        f.call('NonMallCreatePayOrder', purchase)
        assert.equal(f.state().monthlyCard.end_time, end + 30 * 86400)
    } finally {
        f.store.close()
    }
})
test('actual unmodified SKU5001 request fulfills locally without payment injection', () => {
    const f = fixture()
    try {
        const packets = f.call('NonMallCreatePayOrder', purchase, 549)
        const notice = packets.find((p) => p.id === 18038)
        assert.equal(notice.data.errcode | 0, -9999)
        assert.equal(notice.data.purchase_sdk_id, 0)
        assert.equal(f.state().monthlyCard.end_time, 1799956800 + 30 * 86400)
        assert.equal(Number(f.state().player.attr_infos.attrs.find((a) => a.attr_id === 902).attr_val), 300)
        const first = packets.find((p) => p.id === 18020).data
        assert.equal(first.is_first, true)
        assert(packets.some((p) => p.id === 18039))
        assert(packets.some((p) => p.id === 18048))
        const before = structuredClone(f.state())
        const repeated = f.call('NonMallCreatePayOrder', purchase, 549)
        assert.equal(repeated.find((p) => p.id === 18020).data.is_first, false)
        assert.ok(!repeated.some((p) => p.id === 18048))
        assert.deepEqual(f.state(), before)
        assert.throws(() => f.call('NonMallCreatePayOrder', { ...purchase, buy_count: 2 }, 549), /nonce reused/)
    } finally {
        f.store.close()
    }
})
test('monthly cards renew beyond the official maximum with no accumulated-day cap', () => {
    const f = fixture()
    try {
        f.call('NonMallCreatePayOrder', { ...purchase, buy_count: 100 })
        f.call('NonMallCreatePayOrder', { ...purchase, buy_count: 100 })
        assert.equal(f.state().monthlyCard.end_time, 1799956800 + 6000 * 86400)
        assert.equal(Number(f.state().player.attr_infos.attrs.find((a) => a.attr_id === 902).attr_val), 60000)
        assert.equal(Object.keys(f.state().mall.localOrders).length, 2)
    } finally {
        f.store.close()
    }
})
test('monthly daily grants are once per reset period and survive repeated renewals', () => {
    const f = fixture()
    try {
        assert.throws(() => f.call('MonthlyCardReward'), { code: ErrorCode.MonthlyCardNotPurchase })
        f.call('NonMallCreatePayOrder', purchase)
        const claim = () => f.call('MonthlyCardReward')
        const result = (packets) => packets.find((p) => p.id === 18021).data
        const before = f.state(),
            encode = protocol.encode
        try {
            protocol.encode = function (schema, ...args) {
                if (schema === protocol.byId.get(18020).rsp) throw Error('monthly-sync-codec')
                return encode.call(this, schema, ...args)
            }
            assert.throws(claim, /monthly-sync-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            protocol.encode = encode
        }
        const packets = claim()
        const first = result(packets)
        assert.deepEqual(
            packets.filter((p) => [5008, 18021, 18020].includes(p.id)).map((p) => p.id),
            [5008, 18021, 18020],
        )
        assert.equal(
            packets.find((p) => p.id === 18020).data.monthly_card_info.monthly_card_client_reward_endtime,
            String(f.state().monthlyCard.claim_until),
        )
        assert(first.rewards.length > 0)
        const diamond = f.state().player.basic_info.diamond
        assert.equal(diamond, 90)
        assert.deepEqual(result(claim()).rewards, [])
        const until = f.state().monthlyCard.claim_until
        const renewal = f.call('NonMallCreatePayOrder', purchase)
        assert.equal(renewal.find((p) => p.id === 18020).data.is_first, false)
        assert.equal(f.state().monthlyCard.claim_until, until)
        assert.deepEqual(result(claim()).rewards, [])
        f.setTime(until)
        f.call('MonthlyCardReward')
        assert.equal(f.state().player.basic_info.diamond, 180)
        f.setTime(f.state().monthlyCard.end_time)
        assert.throws(() => f.call('MonthlyCardReward'), {
            message: /not active/,
            code: ErrorCode.MonthlyCardNotPurchase,
        })
    } finally {
        f.store.close()
    }
})

test('GM monthcard adds uncapped days without changing official client hooks', () => {
    const f = fixture()
    try {
        const text = (s) => Buffer.from(s).toString('base64')
        f.call('GMCommand', { command: text('monthcard'), args: [text('10')] })
        assert.equal(f.state().monthlyCard.end_time, 1799956800 + 300 * 86400)
        f.call('GMCommand', { command: text('monthcard 10') })
        assert.equal(f.state().monthlyCard.end_time, 1799956800 + 600 * 86400)
    } finally {
        f.store.close()
    }
})
