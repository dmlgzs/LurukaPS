import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'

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
            [daily, [1000, 1110, 1120, 1211, 1212, 1221, 1222, 200001, 200023, 200024]],
            [weekly, [502, 130100, 200011, 200022, 200025]],
            [monthly, [504]],
        ]
        const expected = new Map(groups.flatMap(([end, ids]) => ids.map((id) => [id, end])))
        // The capture reports a daily notification for 200023, while its
        // current catalogue has only weekly and permanent slots. Do not
        // invent a daily stock rollover to match unrelated red-dot metadata.
        const login = read(f.entryPackets)
        assert.deepEqual(
            [...login.keys()].filter((id) => login.get(id) !== expected.get(id)),
            [200023],
        )
        assert.equal(login.get(200023), weekly)
        expected.set(200023, weekly)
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
