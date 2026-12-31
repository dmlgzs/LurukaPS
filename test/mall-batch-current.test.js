import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function query(f, id, request) {
    const entry = f.protocol.byId.get(id)
    const packets = f.call(entry.name.slice('CSProto'.length), request)
    assert.deepEqual(
        packets.map((p) => p.id),
        [id],
    )
    return f.protocol.decode(entry.rsp, packets[0].payload)
}
function readOnly(f, fn) {
    const transact = f.store.transact
    f.game.queryReadOptimization = true
    f.store.transact = () => assert.fail('ordinary list query started a transaction')
    try {
        return fn()
    } finally {
        f.store.transact = transact
    }
}

test('18054 reads diamond tabs once in client order, preserving the 18030 purchase and reset view', () => {
    const f = achievementFixture('mall-batch-diamond')
    try {
        const ids = f.tables
            .get('mall_shop')
            .filter((row) => row.goodsList)
            .map((row) => row.shopId)
            .reverse()
        assert.ok(ids.includes(201) && ids.includes(401))
        const old = ids.map((diamond_shop_id) => query(f, 18030, { diamond_shop_id }))
        const batch = (diamond_shop_id_list) => query(f, 18054, { diamond_shop_id_list }).diamond_shop_list
        const rows = readOnly(f, () => batch([...ids, ids[0]]))
        assert.deepEqual(rows, old)
        assert(
            rows.every((row) => row.diamond_goods_list.length && row.diamond_goods_list.every((g) => !g.is_pay_goods)),
        )
        assert.deepEqual(batch([]), [])
        const mixed = batch([0, 201, 999999])
        assert.deepEqual(
            mixed[1],
            old.find((r) => r.diamond_shop_id === 201),
        )
        for (const row of [mixed[0], mixed[2]]) {
            assert.equal(row.errcode, ErrorCode.MallShopNotExist)
            assert.deepEqual(row.diamond_goods_list, [])
        }
    } finally {
        f.store.close()
    }
})

test('18055 serves single and grouped pay tabs and observes a pending novice pack once', () => {
    const f = achievementFixture('mall-batch-pay')
    try {
        const ids = f.tables
            .get('mall_shop')
            .filter((row) => row.goodsListPurchase)
            .map((row) => row.shopId)
        const batch = (pay_shop_id_list) => query(f, 18055, { pay_shop_id_list }).pay_shop_list
        const single = (pay_shop_id) => query(f, 18032, { pay_shop_id })
        const old = ids.map(single)
        assert.deepEqual(
            readOnly(f, () => batch(ids)),
            old,
        )
        assert.deepEqual(batch([701]), [single(701)])
        assert(old.every((row) => row.pay_goods_list.length && row.pay_goods_list.every((g) => g.is_pay_goods)))
        const shop = f.tables
            .get('mall_shop')
            .find((row) => String(row.ModulePath).endsWith('/ModuleShopSpecialGift.prefab'))
        const id = Number(shop.goodsListPurchase)
        const goods = f.tables.get('mall_pay_goods').find((row) => row.goodsId === id)
        f.store.transact(f.session.id, 0, (state) => {
            // Simulate an already delivered pack whose entitlement has not yet been observed.
            state.mall ??= {}
            state.mall.purchases = { ['pay:' + id]: { count: 1, period: 0 } }
            state.mall.localOrders = {
                test: {
                    mode: 'offline-simulated',
                    id: 'test',
                    created_at: 1799999990,
                    count: 1,
                    purchase_sdk_id: goods.purchaseSdkID,
                    gift: { pay_shop_id: shop.shopId, pay_goods_id: id },
                },
            }
        })
        const packets = f.call('PlayerMallBatchGetPayGoodsList', { pay_shop_id_list: [shop.shopId, 701] })
        const sync = packets.findIndex((p) => p.id === 18040)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 18055))
        assert.equal(f.state().mall.novicePack.loginDays.length, 1)
        assert.equal(readOnly(f, () => batch([shop.shopId]))[0].pay_goods_list[0].curr_purchase_num, 1)
        assert.deepEqual(batch([shop.shopId]), [single(shop.shopId)])
    } finally {
        f.store.close()
    }
})
