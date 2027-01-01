import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ShopCatalog } from '../src/shops.js'
import { ErrorCode } from '../src/error-codes.js'

test('6077 closes only the unavailable PT group after map and grid readiness', (t) => {
    const f = achievementFixture('pt-shop-switch')
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) => {
        s.world.map_id = 100
    })
    // Tables with the pavilion open the group; its own test covers that.
    const open = f.game.shops.catalog.closedShopGroups().length === 0
    const list = (frames) =>
        frames.filter((p) => p.id === 6077).map((p) => f.protocol.decode('cs.CSRepeatedUint32', p.payload).u32s)
    assert.deepEqual(list(f.call('MapLoadFinish')), [])
    const grid = () => f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    assert.deepEqual(list(grid()), open ? [] : [[1002]])
    assert.deepEqual(list(grid()), [])
    assert.deepEqual(list(f.call('MapLoadFinish')), [])
    if (open) return
    assert.throws(() => f.call('ShopInfoReq', { shop_id: 100201 }), { code: ErrorCode.ShopNotOpen })
    assert.throws(() => f.call('ShopBuyItems', { shop_id: 100201, items: [] }), { code: ErrorCode.ShopNotOpen })
    assert.equal(f.game.shops.catalog.shop(100101, f.state(), 1800000000).config.groupId, 1001)
})
test('6077 reopens the PT group only after all branch references resolve', () => {
    const ids = [100201, 100202, 100203]
    const rows = {
        game: [],
        common_timelimit: [],
        shop_group: [{ shopGroupId: 1002, shopList: ids.join('|') }],
        shop: ids.map((shopId, i) => ({ shopId, groupId: 1002, goodsList: String(i + 1) })),
        shop_slot: ids.map((_, i) => ({ slotId: i + 1, slotType: 1, slotParam: i + 1 })),
        goods: ids.map((_, i) => ({ goodsId: i + 1, item: '3#501000#1', costId: '10#10021#120' })),
    }
    const closed = () => new ShopCatalog({ get: (name) => rows[name] }).closedShopGroups()
    assert.deepEqual(closed(), [])
    rows.shop[0].timelimit = 60021
    assert.deepEqual(closed(), [1002])
    rows.common_timelimit.push({ id: 60021, startTime: '20270105-040000', endTime: '20270216-035959' })
    rows.goods[0].timelimit = 60023
    assert.deepEqual(closed(), [1002])
    rows.goods[0].startTime = '20270106-040000'
    assert.deepEqual(closed(), [])
    rows.goods.pop()
    assert.deepEqual(closed(), [1002])
})
