import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'

function shopPacket(f, packets) {
    const id = f.protocol.byName.get('CSProtoSyncGrowupShopData').id,
        packet = packets.find((p) => p.id === id)
    assert(packet)
    return f.protocol.decode(f.protocol.byId.get(id).rsp, packet.payload)
}

test('10413 second-day shop sync contains the market guide food and wanted candidates without unlocking all shops early', () => {
    const f = qualifiedGrowupFixture('growup-shop-guide-first-day')
    try {
        assert.equal(f.entry().growupShop.goods.length, 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.action_count = 2
        })
        const payload = shopPacket(f, f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })),
            rows = new Map(f.tables.get('game_events_cul_shop').map((row) => [row.id, row])),
            restaurant = payload.datas.find((row) => row.type === 1).data,
            wanted = payload.datas.find((row) => row.type === 4).data
        assert(restaurant.length > 0)
        assert(restaurant.every((item) => rows.get(item.id).goodstype === 4 && item.state === 1))
        assert(wanted.length > 0)
        assert(wanted.every((item) => rows.get(item.id).goodstype === 2))
        assert(payload.datas.filter((row) => [2, 3].includes(row.type)).every((row) => row.data.length === 0))
    } finally {
        f.store.close()
    }
})

test('10437 repairs eligible legacy shop tabs with current definitions, preserves purchases and rolls back failed synchronization', () => {
    const f = qualifiedGrowupFixture('growup-shop-guide-legacy')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup
            // Trusted first-examination-completed checkpoint, not a battle replay.
            Object.assign(g, { cur_stage: 2, cur_growup_stage: 4, cur_growup_trail_stage: 1, action_count: 0 })
            g.cur_cost_expedition_count = f.game.activities.growup.config(60002).expeditionCount
            Object.assign(entry.growupRuntime, { eventsDay: 4, eventsPreparedDay: 4, shopUnlockedTypes: [1, 3, 4] })
            Object.assign(entry.growupShop, {
                day: 4,
                goods: [
                    { id: 115, start_sell_day: 4, is_sold: true, sold_day: 4 },
                    ...[116, 117, 118, 119, 120, 121, 122].map((id) => ({
                        id,
                        start_sell_day: 4,
                        is_sold: false,
                    })),
                ],
                counts: [{ sub_type: 3, cur_day_buy_times: 1, cur_buy_times: 2 }],
            })
        })
        const before = structuredClone(f.state()),
            money = f.entry().growupFinance.data.cur_money,
            encode = f.protocol.encode,
            request = { activity_id: 60002 }
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupShopData').rsp) throw Error('guide-shop-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpEnterReq', request), /guide-shop-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const payload = shopPacket(f, f.call('ActivityGrowUpEnterReq', request)),
            shops = payload.datas.filter((row) => [1, 2, 3].includes(row.type) && row.data.length)
        assert.deepEqual(
            shops.map((row) => row.type),
            [1, 2, 3],
            'native RefreshTabs now creates the three guide targets',
        )
        assert(shops.every((shop) => shop.data.filter((good) => good.state === 1).length <= shop.max_good_num))
        assert.equal(
            shops[0].data.find((good) => good.id === 122).state,
            3,
            'keep excess stock privately until capacity is free',
        )
        const blocked = structuredClone(f.state())
        assert.throws(() => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: 122 }), {
            code: ErrorCode.ActivityGrowUpInvalidParam,
        })
        assert.deepEqual(f.state(), blocked, 'hidden excess stock cannot be bought by bypassing the UI')
        assert.equal(f.entry().growupFinance.data.cur_money, money)
        assert.deepEqual(
            f.entry().growupShop.goods.find((row) => row.id === 115),
            before.activities[60002].growupShop.goods[0],
        )
        assert.deepEqual(f.entry().growupShop.counts, before.activities[60002].growupShop.counts)
        const stock = structuredClone(f.entry().growupShop)
        f.call('ActivityGrowUpEnterReq', request)
        assert.deepEqual(f.entry().growupShop, stock, 'continued entry does not replenish or reset purchase history')
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.activities[60002].growupShop, stock)
        assert.deepEqual(f.state().player.guide_infos, before.player.guide_infos, 'do not replay or complete guides')
    } finally {
        f.store.close()
    }
})
