import test from 'node:test'
import assert from 'node:assert/strict'
import oil from './fixtures/growup-shop-oil-201-current.json' with { type: 'json' }
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { growupShopSnapshot } from '../src/growup-shop.js'
import { growupShopDebtTerms } from '../src/growup-finance.js'
import { recordCultTrialResult } from '../src/cult-trial.js'
import { committedPlayer } from './helpers/committed-player.js'
import { grantGrowupStatus } from '../src/growup-status-charges.js'
import { growupTrialMoneyReward } from '../src/growup-trial-rewards.js'
import { ErrorCode } from '../src/error-codes.js'

function creditCheckpoint(f, phase = 2) {
    f.store.transact(f.session.id, 0, (s) => {
        const entry = s.activities[60002],
            system = f.game.activities.growup,
            g = system.ensure(entry, 60002),
            config = system.config(60002),
            day =
                Array.from({ length: phase - 1 }, (_, i) => config[`trainingDayNum${i + 1}`]).reduce(
                    (a, b) => a + b,
                    0,
                ) + 3,
            wallet = entry.growupFinance.data
        // Trusted prior examinations already repaid: no full-run replay.
        g.cur_stage = phase
        g.cur_growup_stage = day
        g.cur_growup_trail_stage = 0
        g.cur_cost_expedition_count = config.expeditionCount
        g.action_count = 0
        g.trails = f.tables
            .get('game_events_cul_trial')
            .filter(
                (row) =>
                    row.systemId === 60002 &&
                    row.phase < phase &&
                    row.difficult === 0 &&
                    row.staring.split('|').includes('201'),
            )
            .sort((a, b) => a.phase - b.phase)
            .map((row) => ({ trail_id: row.trialId, star: 3, score: '6000', rate: 10000, guid: g.guid }))
        delete g.cur_event_data
        entry.growupRuntime.eventsDay = day
        entry.growupRuntime.eventsPreparedDay = day
        wallet.cur_money = 10000
        const debt = phase === 2 ? 40000 : 50000
        wallet.card_base = [{ day: 0, stage: phase, money: debt, type: 1 }]
        wallet.cur_liability = 0
        wallet.total_loan_money = phase === 2 ? 60000 : 110000
        system.effects(g, 60002, '23118', () => 0)
    })
    const snapshot = growupShopSnapshot(f.tables, f.entry(), 60002, 60002),
        item = snapshot.datas
            .filter((shop) => shop.type === 3)
            .flatMap((shop) => shop.data)
            .find(
                (item) =>
                    item.state === 1 &&
                    f.tables.get('game_events_cul_shop').some((row) => row.id === item.id && row.name === '刀架·初级'),
            )
    assert(item, 'the first legal equipment can be stocked when its shop category unlocks')
    const good = f.tables.get('game_events_cul_shop').find((row) => row.systemId === 60002 && row.id === item.id)
    return { item, good, terms: growupShopDebtTerms(f.tables, 60002, good) }
}
const wallet = (f) => f.entry().growupFinance.data

test('10435 credit pays the discounted deposit now, grants equipment once and repays its unscaled balance after the next live examination', () => {
    const f = qualifiedGrowupFixture('growup-credit-current')
    try {
        assert(
            !growupShopSnapshot(f.tables, f.entry(), 60002, 60002).datas.find((row) => row.type === 3).data.length,
            'later shop defaults must not fill stock before its authored category unlock',
        )
        const { good, terms } = creditCheckpoint(f),
            system = f.game.activities.growup,
            type = f.tables
                .get('game_events_cul_credit')
                .find((row) => row.eventsid === 60002 && row.desc === '商店债务').id
        assert.equal(terms.bills[0].type, type)
        assert.equal(growupShopDebtTerms(f.tables, 60002, { ...good, debt: '600#999999' }), null)
        assert.equal(growupShopDebtTerms(f.tables, 60002, { ...good, debt: '600#2|600#2' }), null)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = system.ensure(entry, 60002)
            // Current authored10% shop discount; deferred money stays raw.
            grantGrowupStatus(
                g,
                f.tables.get('game_events_cul_status').find((row) => row.statusID === 20065),
                entry,
            )
            entry.growupFinance.data.cur_money = 1
        })
        const beforeInsufficient = structuredClone(f.state())
        assert.throws(
            () => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: good.id }),
            (error) => error.code === ErrorCode.ActivityGrowUpShopCostError,
        )
        assert.deepEqual(f.state(), beforeInsufficient)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growupFinance.data.cur_money = 10000
        })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode,
            entry = f.protocol.byName.get('CSProtoActivityGrowUpShopBuyReq'),
            frame = {
                id: entry.id,
                seq: 61000,
                payload: f.protocol.encode(entry.req, { activity_id: 60002, good_id: good.id }),
            }
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupCreditCardData').rsp) throw Error('credit-sync-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /credit-sync-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.game.dispatch(f.session, frame),
            price = Math.floor((good.cost * 9000) / 10000),
            loan = wallet(f).card_base.find((bill) => bill.type === type)
        const shop = f.protocol.decode(f.protocol.byId.get(10434).rsp, packets.find((p) => p.id === 10434).payload)
        const receipt = shop.datas.flatMap((row) => row.data ?? []).find((item) => item.id === good.id)
        assert.equal(receipt.cost, good.cost, 'stock keeps the full deposit before discounts')
        assert.notEqual(price, receipt.cost)
        assert.equal(wallet(f).cur_money, 10000 - price)
        assert.equal(wallet(f).cur_liability, 0)
        assert.equal(wallet(f).total_loan_money, 60000 + terms.total)
        assert.deepEqual(loan, { day: 0, stage: 2, money: terms.total, type })
        assert.equal(f.entry().growup.train_options.find((row) => row.train_option_id === 1).train_lv, 2)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(f.state().player.attr_infos, before.player.attr_infos)
        assert(packets.some((packet) => packet.id === f.protocol.byName.get('CSProtoSyncGrowUpTrainOptionData').id))
        const settled = structuredClone(f.entry())
        f.game.dispatch(f.session, frame)
        assert.deepEqual(f.entry(), settled)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.data,
            wallet(f),
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.cur_growup_trail_stage = 2
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 211 })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 211 })
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, {
                battle_complete: true,
                star: 3,
                score: 6000,
                score_rate: 10000,
                status: 3,
                end_time: 1800000000,
            })
            recordCultTrialResult(f.tables, s, 1800000000)
        })
        const trial = f.tables
                .get('game_events_cul_trial')
                .find((row) => row.systemId === 60002 && row.trialId === 211),
            gross = growupTrialMoneyReward(f.tables, f.entry().growup, trial, 3),
            available = wallet(f).cur_money
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 211 })
        assert.equal(wallet(f).cur_money, available + gross - 40000 - terms.total)
        assert(!wallet(f).card_base.some((bill) => bill.type === type))
        assert(
            wallet(f).history.some(
                (row) => row.card_type === 1 && row.history.type === type && row.history.money === terms.total,
            ),
        )
        const paid = structuredClone(wallet(f))
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 211 })
        assert.deepEqual(wallet(f), paid)
    } finally {
        f.store.close()
    }
})

test('credit debt is also due after a legal final examination sweep and insufficient repayment keeps the failed bill without a successful ending', () => {
    const f = qualifiedGrowupFixture('growup-credit-bankrupt-final')
    try {
        const { good, terms } = creditCheckpoint(f, 3)
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: good.id })
        // Build debt from real stocked purchases, not an invented base bill.
        const extra = growupShopSnapshot(f.tables, f.entry(), 60002, 60002)
            .datas.filter((shop) => shop.type === 3)
            .flatMap((shop) => shop.data)
            .filter((item) => item.state === 1)
            .map((item) =>
                f.tables.get('game_events_cul_shop').find((row) => row.systemId === 60002 && row.id === item.id),
            )
            .filter((row) => row.debt)
            .sort(
                (a, b) => growupShopDebtTerms(f.tables, 60002, b).total - growupShopDebtTerms(f.tables, 60002, a).total,
            )
            .slice(0, 2)
        assert.equal(extra.length, 2)
        for (const row of extra) f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: row.id })
        // Newly vacant slots are replenished on purchase, without waiting a day.
        const later = growupShopSnapshot(f.tables, f.entry(), 60002, 60002)
            .datas.filter((shop) => shop.type === 3)
            .flatMap((shop) => shop.data)
            .filter((item) => item.state === 1)
            .map((item) =>
                f.tables.get('game_events_cul_shop').find((row) => row.systemId === 60002 && row.id === item.id),
            )
            .filter((row) => row.debt)
            .sort(
                (a, b) => growupShopDebtTerms(f.tables, 60002, b).total - growupShopDebtTerms(f.tables, 60002, a).total,
            )[0]
        assert(later)
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: later.id })
        const due = wallet(f).card_base.reduce((sum, bill) => sum + bill.money, 0)
        assert(due > 60000)
        const run = f.entry().growup.guid
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup
            g.cur_growup_trail_stage = 3
            for (const attr of g.growup_train_attr) attr.attr_value = 1000
            entry.growupFinance.data.cur_money = 0
            entry.growupArchive = {
                version: 1,
                archive: [],
                history_trail_stage: 3,
                endless_max_score: '0',
                endless_max_wave: 0,
                rank_permyriad_max: 0,
                trails: [{ trail_id: 311, star: 3, score: '6000', guid: g.guid }],
            }
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 311 })
        f.call('SweepCultTrial', { activity_id: 60002, trial_id: 311 })
        assert.equal(f.entry().growup.cur_starting_id, 0)
        assert.equal(f.entry().growupFailedRuns[run].due, due)
        assert(
            f
                .entry()
                .growupFailedRuns[run].credit_card.card_base.some(
                    (bill) => bill.type === terms.bills[0].type && bill.stage === 3,
                ),
        )
        assert.equal(f.entry().growup.end_data.complete_end.length, 0)
        assert.equal(Object.keys(f.entry().growupPermanent.endings).length, 0)
        const closed = structuredClone(f.entry())
        f.call('SweepCultTrial', { activity_id: 60002, trial_id: 311 })
        assert.deepEqual(f.entry(), closed)
    } finally {
        f.store.close()
    }
})

test('10435 observed oil can be bought twice the same day but replay cannot charge or grant twice', () => {
    const f = qualifiedGrowupFixture('growup-oil-repeat')
    const [sample] = oil.shopObservations
    try {
        creditCheckpoint(f)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup
            entry.growupFinance.data.cur_money = sample.before.money
            g.cur_growup_stage = sample.day
            g.growup_train_attr.find((a) => a.attr_id === sample.attrId).attr_value = sample.before.value
            const training = g.train_options.find((o) => o.train_option_id === 1)
            Object.assign(training, { train_lv: sample.level, train_exp: 12 })
            grantGrowupStatus(
                g,
                f.tables.get('game_events_cul_status').find((row) => row.statusID === sample.status),
                entry,
            )
            entry.growupShop.goods = [{ id: sample.goodId, start_sell_day: sample.day, is_sold: false }]
        })
        const schema = f.protocol.byId.get(10435)
        const frame = {
            id: 10435,
            seq: 74000,
            payload: f.protocol.encode(schema.req, { activity_id: 60002, good_id: sample.goodId }),
        }
        const buy = (expected) => {
            const frames = f.game.dispatch(f.session, frame)
            const shop = f.protocol.decode(f.protocol.byId.get(10434).rsp, frames.find((p) => p.id === 10434).payload)
            const item = shop.datas.flatMap((row) => row.data ?? []).find((row) => row.id === sample.goodId)
            assert.equal(item.state, expected.state)
            assert.equal(item.is_sold, expected.isSold)
            assert.equal(item.start_sell_day, sample.day)
            const e = f.entry()
            assert.equal(e.growupFinance.data.cur_money, expected.money)
            assert.equal(e.growup.growup_train_attr.find((a) => a.attr_id === sample.attrId).attr_value, expected.value)
        }
        buy(sample.after)
        const first = structuredClone(f.entry())
        assert(!f.game.dispatch(f.session, frame).some((p) => p.id === 10417))
        assert.deepEqual(f.entry(), first)
        frame.seq++
        buy(sample.repeat)
        assert.equal(f.entry().growupShop.counts.find((c) => c.sub_type === 5).cur_day_buy_times, 2)
        assert.deepEqual(wallet(f).card_base, first.growupFinance.data.card_base)
    } finally {
        f.store.close()
    }
})

test('10435 last training tool opens matching oil and repeat sales retain the unobserved base amount', () => {
    const f = qualifiedGrowupFixture('training-oil-slot')
    try {
        creditCheckpoint(f)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup
            const option = g.train_options.find((o) => o.train_option_id === 2)
            Object.assign(option, { train_lv: 4, train_exp: 8 })
            grantGrowupStatus(
                g,
                f.tables.get('game_events_cul_status').find((r) => r.statusID === 20118),
                entry,
            )
            entry.growupFinance.data.cur_money = 20000
        })
        const stock = (frames) =>
            f.protocol
                .decode(f.protocol.byId.get(10434).rsp, frames.find((p) => p.id === 10434).payload)
                .datas.find((d) => d.type === 3)
                .data.filter((item) => item.state === 1)
                .map((item) => item.id)
        const before = stock(f.call('ActivityGrowUpEnterReq', { activity_id: 60002 }))
        assert(before.includes(94))
        assert(!before.includes(113))
        const buy = (good_id) => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id })
        const saved = f.state()
        assert.throws(() => buy(113), { code: ErrorCode.ActivityGrowUpInvalidParam })
        assert.deepEqual(f.state(), saved)
        const next = stock(buy(94))
        assert(next.includes(113) && !next.includes(94) && !next.includes(111))
        const attr = () => f.entry().growup.growup_train_attr.find((row) => row.attr_id === 202).attr_value
        const old = attr(),
            money = wallet(f).cur_money
        assert(stock(buy(113)).includes(113))
        assert(stock(buy(113)).includes(113))
        assert.equal(attr() - old, 50)
        assert.equal(money - wallet(f).cur_money, 6400)
    } finally {
        f.store.close()
    }
})
test('10435 cash-only stock in the credit-capable shop pays its price without inventing a loan', () => {
    const f = qualifiedGrowupFixture('growup-credit-shop-cash-good')
    try {
        creditCheckpoint(f)
        const good = f.tables
            .get('game_events_cul_shop')
            .find(
                (row) =>
                    row.systemId === 60002 && row.type === 3 && !row.debt && row.staringId.split('|').includes('201'),
            )
        assert(good)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002]
            // Existing legal inventory checkpoint: preserved stock may differ
            // from a newly generated ID-ordered selection. No unknown good is admitted.
            entry.growupShop.goods = entry.growupShop.goods.filter(
                (item) =>
                    f.tables.get('game_events_cul_shop').find((row) => row.systemId === 60002 && row.id === item.id)
                        .type !== 3,
            )
            entry.growupShop.goods.push({ id: good.id, start_sell_day: entry.growup.cur_growup_stage, is_sold: false })
        })
        const before = structuredClone(wallet(f)),
            attributes = f.entry().growup.growup_train_attr.reduce((sum, attr) => sum + attr.attr_value, 0)
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: good.id })
        assert.equal(wallet(f).cur_money, before.cur_money - good.cost)
        assert.equal(wallet(f).cur_liability, before.cur_liability)
        assert.equal(wallet(f).total_loan_money, before.total_loan_money)
        assert.deepEqual(wallet(f).card_base, before.card_base)
        assert(f.entry().growup.growup_train_attr.reduce((sum, attr) => sum + attr.attr_value, 0) > attributes)
    } finally {
        f.store.close()
    }
})
