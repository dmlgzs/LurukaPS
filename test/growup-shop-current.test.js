import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { growupShopSnapshot } from '../src/growup-shop.js'
import { growupShopBenefit } from '../src/growup-shop-benefits.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantGrowupStatus } from '../src/growup-status-charges.js'
import { previewGrowupMoney } from '../src/growup-finance.js'
import { growupAttributeReward } from '../src/growup-reward-modifiers.js'

function firstTravel(f) {
    for (let i = 0; i < 6; i++) f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
    assert.equal(f.entry().growup.cur_growup_stage, 3)
}
const shopRows = (f) => growupShopSnapshot(f.tables, f.entry(), 60002, 60002).datas.flatMap((row) => row.data)
const activeGood = (f, subtype, except) =>
    shopRows(f)
        .map((item) => ({
            item,
            good: f.tables.get('game_events_cul_shop').find((good) => good.id === item.id && good.systemId === 60002),
        }))
        .find(({ item, good }) => item.state === 1 && good.goodstype === subtype && good.id !== except)

test('10435 uses the current LOCAL benefit, cash and daily limits, survives replay and rolls back a failed10434 encoding', () => {
    const f = qualifiedGrowupFixture('growup-shop-current')
    try {
        firstTravel(f)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.growup_stamina.stamina = 10
        })
        const { good, item } = activeGood(f, 3),
            before = structuredClone(f.entry()),
            backpack = structuredClone({ items: f.state().player.sbag_infos, currency: f.state().player.attr_infos }),
            request = f.protocol.byName.get('CSProtoActivityGrowUpShopBuyReq'),
            frame = {
                id: request.id,
                seq: 60000,
                payload: f.protocol.encode(request.req, { activity_id: 60002, good_id: good.id }),
            },
            packets = f.game.dispatch(f.session, frame),
            commands = growupShopBenefit(f.tables, good)
        assert.equal(f.entry().growupFinance.data.cur_money, before.growupFinance.data.cur_money - item.cost)
        assert(f.entry().growup.growup_stamina.stamina > 10)
        assert(commands.some((command) => command.kind === 'stamina'))
        assert.equal(f.entry().growup.action_count, before.growup.action_count)
        assert.equal(f.entry().growup.cur_cost_expedition_count, before.growup.cur_cost_expedition_count)
        assert(Array.isArray(backpack.items.items) && Array.isArray(backpack.currency.attrs))
        assert.deepEqual({ items: f.state().player.sbag_infos, currency: f.state().player.attr_infos }, backpack)
        const sync = (name) => packets.find((packet) => packet.id === f.protocol.byName.get(name).id)
        assert(sync('CSProtoSyncGrowupShopData'))
        assert(sync('CSProtoSyncGrowupCreditCardData'))
        const settled = structuredClone(f.entry())
        f.game.dispatch(f.session, frame)
        assert.deepEqual(f.entry(), settled)
        const other = activeGood(f, 3, good.id)
        assert(other)
        assert.throws(
            () => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: other.good.id }),
            (error) => error.code === ErrorCode.ActivityGrowUpShopBuyTimesMax,
        )
        assert.deepEqual(f.entry(), settled)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                system = f.game.activities.growup
            system.effects(system.ensure(entry, 60002), 60002, '22713', () => 0)
        })
        const dessert = activeGood(f, 3, good.id),
            encode = f.protocol.encode,
            saved = structuredClone(f.state())
        assert(dessert)
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupShopData').rsp) throw Error('shop-sync-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(
                () => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: dessert.good.id }),
                /shop-sync-codec/,
            )
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), saved)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupShop,
            settled.growupShop,
        )
        const cash = f.entry().growupFinance.data.cur_money
        assert.throws(
            () => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: 91 }),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.equal(f.entry().growupFinance.data.cur_money, cash)
    } finally {
        f.store.close()
    }
})

test('current authored wanted branch accumulates checks, offers the follow-up and shares training experience and daily status counters', () => {
    const f = qualifiedGrowupFixture('growup-shop-effects-current'),
        system = f.game.activities.growup
    try {
        firstTravel(f)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = system.ensure(entry, 60002)
            system.effects(g, 60002, '22811|22811|22811', () => 0)
            assert.equal(g.rand_info.find((row) => row.id === 8).value, 3)
            system.effects(g, 60002, '23101', () => 0)
            const step = system.eventSteps(4001).find((row) => row.option.split('|').includes('4001012')),
                event = g.event_datas.find((row) => row.event_id === 4001)
            system.setEventStep(event, step)
            g.cur_event_data = { activity_id: 60002, event_id: 4001, cur_step: step.step, event_option_infos: [] }
            g.rand_info.find((row) => row.id === 8).value = 1
        })
        f.call('ActivityGrowUpEventSelectReq', { activity_id: 60002, event_id: 4001, optional_id: 4001012 })
        assert(f.entry().growup.event_datas.some((row) => row.event_id === 4002 && !row.finish))
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = system.ensure(entry, 60002)
            delete g.cur_event_data
            const before = g.action_count
            system.effects(g, 60002, '22825|22713|22711', () => 0)
            assert.equal(g.train_options.find((row) => row.train_option_id === 1).train_lv, 2)
            assert.equal(g.action_count, before)
            for (const statusId of [20134, 20141])
                grantGrowupStatus(
                    g,
                    f.tables.get('game_events_cul_status').find((row) => row.statusID === statusId),
                    entry,
                )
        })
        let g = f.entry().growup
        assert.equal(previewGrowupMoney(f.tables, g, 60002, 100, 2), 160)
        f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })
        g = f.entry().growup
        assert.equal(g.growup_status.find((row) => row.status_id === 20134).cur_count, 1)
        assert.equal(growupAttributeReward(f.tables, g, 60002, 2, 100), 102)
        assert.equal(previewGrowupMoney(f.tables, g, 60002, 100, 2), 160)
        f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
        assert.equal(
            previewGrowupMoney(f.tables, f.entry().growup, 60002, 100, 2),
            160,
            'income does not age a daily buff',
        )
        f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
        assert.equal(previewGrowupMoney(f.tables, f.entry().growup, 60002, 100, 2), 145)
    } finally {
        f.store.close()
    }
})
