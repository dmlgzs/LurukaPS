import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('goods whose time has no date are listed and sold under their other limits', (t) => {
    const f = achievementFixture('undated-slot', ':memory:', {
        now: 1800000000,
        prepareTables(tables) {
            tables.cache.set(
                'shop',
                tables.get('shop').map((row) => (row.shopId === 502 ? { ...row, goodsList: '502001|502002' } : row)),
            )
            tables.cache.set(
                'goods',
                tables
                    .get('goods')
                    .map((row) =>
                        row.goodsId === 502002 ? { ...row, timelimit: 9502002, startTime: '', endTime: '' } : row,
                    ),
            )
        },
    })
    t.after(() => f.store.close())
    const sync = f.entryPackets.find((p) => p.id === 6076)
    assert.ok(f.protocol.decode(f.protocol.byId.get(6076).rsp, sync.payload).data.some((row) => row.shop_id === 502))
    const packet = f.call('ListShopArrayItems', { shop_ids: [502, 504] }).find((p) => p.id === 6073)
    const { infos } = f.protocol.decode('SCListShopItemsArray', packet.payload)
    assert.deepEqual(
        infos[0].shop_items.map((item) => item.goods_id),
        [502001, 502002],
    )
    assert.ok(infos[1].shop_items.length)
    const level = (lv) =>
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = lv
            const attrs = state.player.attr_infos.attrs.filter((row) => row.attr_id !== 413)
            state.player.attr_infos.attrs = [...attrs, { attr_id: 413, attr_val: '2000' }]
        })
    const buy = (times) =>
        f.call('ShopBuyItems', { shop_id: 502, items: [{ slot_id: 502002, goods_id: 502002, times }] })
    const eggs = () => f.state().petEggs?.length ?? 0
    level(24)
    assert.throws(() => buy(1), { code: ErrorCode.ShopItemUnlock })
    level(25)
    const before = eggs()
    buy(12)
    assert.equal(eggs(), before + 12)
    assert.throws(() => buy(1), { code: ErrorCode.ShopGoodsConfLimit })
})

test('6073 and 6072 preserve unlimited stock while keeping timed availability and real purchases', (t) => {
    // 20261215214826, lines 307/328: a level 38 account requests both shops together.
    const f = achievementFixture('ordinary-shop-wire', ':memory:', { now: 1797342616 })
    t.after(() => f.store.close())
    const { protocol, store, session } = f
    const decode = (frames, id) => protocol.decode(protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    store.transact(session.id, 0, (state) => {
        state.player.basic_info.lv = 38
        const attrs = state.player.attr_infos.attrs
        const currency = attrs.find((a) => a.attr_id === 413)
        if (currency) currency.attr_val = '32'
        else attrs.push({ attr_id: 413, attr_val: '32' })
    })
    const listed = decode(f.call('ListShopArrayItems', { shop_ids: [502, 504] }), 6073).infos
    assert.deepEqual(
        listed.map((r) => [r.shop_id, r.begin_time, r.end_time, r.shop_items.length]),
        [
            [502, 0, 0, 17],
            [504, 0, 0, 5],
        ],
    )
    const stock = (shop, id) => shop.shop_items.find((row) => row.goods_id === id)
    assert.equal(stock(listed[0], 502014).shop_store_num, 0xffffffff)
    assert.equal(stock(listed[0], 502001).shop_store_num, 20)
    assert.equal(stock(listed[0], 502015).dead_time, 1797796800)
    assert.equal(stock(listed[1], 504001).dead_time, 1798747200)
    assert.deepEqual(stock(listed[1], 504003).unlock_progress, [38])
    const purchase = f.call('ShopBuyItems', { shop_id: 502, items: [{ slot_id: 502014, goods_id: 502014, times: 2 }] })
    const bought = stock(decode(purchase, 6072).shop_info, 502014)
    assert.equal(bought.buy_times, 2)
    assert.equal(bought.shop_store_num, 0xffffffff)
    assert.equal(bought.dead_time, 0)
    assert.equal(f.state().shopPurchases['502:502014'].count, 2)
    const timed = decode(f.call('ShopInfoReq', { shop_id: 100101 }), 6072).shop_info
    assert.ok(timed.begin_time > 0 && timed.end_time > timed.begin_time)
})

test('6076 uses current stock windows and advances once per boundary without clearing purchases', () => {
    // Official 20261215214826 lines 98/101. Compare by shop ID, not map iteration order.
    let now = 1797342616
    const f = achievementFixture('shop-refresh-clock', ':memory:', {
        now: () => now,
        storeOptions: { layoutVersion: 5 },
    })
    const { game, protocol, store, session } = f
    const schema = protocol.byId.get(6076).rsp
    const read = (frames) => {
        const matches = frames.filter((p) => p.id === 6076)
        assert.equal(matches.length, 1)
        const rows = protocol.decode(schema, matches[0].payload).data
        assert(rows.every((r) => r.begin_time === 0 && r.shop_items.length === 0))
        return new Map(rows.map((r) => [r.shop_id, r.end_time]))
    }
    const tick = () => game.tick(session.id, session)
    try {
        const daily = 1797364800,
            weekly = 1797796800,
            monthly = 1798747200
        const groups = [
            [daily, [1000, 1110, 1120, 1211, 1212, 1221, 1222, 200001, 200024]],
            [weekly, [502, 130100, 200011, 200022, 200023, 200025]],
            [monthly, [504]],
        ]
        const expected = new Map(groups.flatMap(([end, ids]) => ids.map((id) => [id, end])))
        const login = read(f.entryPackets)
        assert.equal(login.get(200023), weekly)
        assert.deepEqual(login, expected)
        assert(f.entryPackets.findIndex((p) => p.id === 6076) > f.entryPackets.findIndex((p) => p.id === 5001))
        const current = game.shops.catalog.refreshCalendar(now)
        assert.equal(current.next, daily)
        assert.equal(game.shops.catalog.refreshCalendar(daily - 1), current)
        const period = game.shops.catalog.item(game.shops.catalog.shops.get(502), 502015, f.state(), now).window
        store.transact(session.id, 0, (state) => {
            state.shopPurchases = { '502:502015': { count: 1, period: period.start } }
        })
        const purchases = f.state().shopPurchases
        now = daily
        const encode = protocol.encode
        protocol.encode = function (type, ...args) {
            if (type === schema) throw Error('6076 deadline encode')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(tick, /6076 deadline encode/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(session.shopRefreshAt, daily)
        const next = read(tick())
        assert.equal(next.get(1000), daily + 86400)
        assert.equal(next.get(502), weekly)
        assert.equal(next.get(504), monthly)
        assert(!tick().some((p) => p.id === 6076))
        now = weekly
        assert.equal(read(tick()).get(502), weekly + 604800)
        assert.deepEqual(f.state().shopPurchases, purchases)
        const query = f.call('ShopInfoReq', { shop_id: 502 }).find((p) => p.id === 6072)
        const list = protocol.decode(protocol.byId.get(6072).rsp, query.payload).shop_info.shop_items
        assert.equal(list.find((row) => row.slot_id === 502015).buy_times, 0)
        assert.equal(list.find((row) => row.slot_id === 502001).dead_time, monthly)
    } finally {
        store.close()
    }
})
