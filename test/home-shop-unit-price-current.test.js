import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ShopCatalog } from '../src/shops.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'
import { homeShopUnitPriceValue } from '../src/home-shop-unit-price-progress.js'

test('current home shop price goal uses a paid unit quote rather than the basket total and preserves purchase rollback and relogin', () => {
    const f = petModelFixture('home-shop-unit-price-current'),
        target = 2050009,
        shop = 200001,
        catalog = new ShopCatalog(f.tables),
        definition = catalog.shops.get(shop),
        current = () => f.state().achievements.entries[target],
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        buy = (slot, times = 1) => ({ shop_id: shop, items: [{ slot_id: slot, goods_id: slot, times }] })
    try {
        assert(achievementCatalogue(f.tables).rules.get(target).supported)
        assert(definition.goodsList.split('|').includes('2010201'))
        f.store.transact(f.session.id, 0, (s) => {
            // Current goods explicitly require player level20; this is an
            // existing-level checkpoint, not a replay of the preceding story.
            s.player.basic_info.lv = 20
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 103, itemnum: 20000 }])
            // A full old unfinished UI value is not a trusted purchase receipt.
            s.achievements.entries[target] = { value: 1000, finishTime: 0, claimed: false }
        })
        call('ShopInfoReq', { shop_id: shop })
        assert.equal(current().value, 0)
        const cheap = catalog.item(definition, 2010110, f.state(), 1800000000)
        assert.equal(cheap.pricing.costs[0].itemnum, 160)
        call('ShopBuyItems', buy(2010110, 7))
        assert.equal(f.state().homeShopUnitPrice.maximum_unit_price, 160)
        assert.equal(current().value, 0, 'a 1120-coin basket is not a unit price above 1000')
        assert.equal(current().finishTime, 0)
        const high = catalog.item(definition, 2010201, f.state(), 1800000000)
        assert.equal(high.pricing.costs[0].itemnum, 5000)
        const before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('home-shop-price-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('ShopBuyItems', buy(2010201)), /home-shop-price-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        call('ShopBuyItems', buy(2010201))
        assert.equal(f.state().homeShopUnitPrice.maximum_unit_price, 5000)
        const equality = structuredClone(f.state())
        equality.homeShopUnitPrice.maximum_unit_price = 1000
        assert.equal(homeShopUnitPriceValue(f.tables, equality, [15024, 1000]), 0)
        equality.homeShopUnitPrice.maximum_unit_price = 1001
        assert.equal(homeShopUnitPriceValue(f.tables, equality, [15024, 1000]), 1000)
        assert.equal(current().value, 1000)
        assert(current().finishTime > 0)
        const terminal = structuredClone(current())
        assert.throws(
            () => call('ShopBuyItems', buy(2010201)),
            (e) => e.code === ErrorCode.ShopGoodsConfLimit,
        )
        assert.deepEqual(current(), terminal)
        call('AchievementReward', { u32: target })
        assert.equal(current().claimed, true)
        const claimed = structuredClone(current())
        call('AchievementReward', { u32: target })
        assert.deepEqual(current(), claimed)
        const noProof = structuredClone(f.state())
        delete noProof.homeShopUnitPrice
        noProof.achievements.entries[target] = { value: 1000, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(f.tables, noProof, 1800000000).achievements.find((r) => r.id === target).count,
            [0],
        )
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(current(), claimed)
        assert.equal(f.state().homeShopUnitPrice.maximum_unit_price, 5000)
        assert.deepEqual(JSON.parse(disk().state).homeShopUnitPrice, f.state().homeShopUnitPrice)
        f.store.transact(f.session.id, 0, (s) => {
            s.homeShopUnitPrice.version = 999
        })
        const unknown = structuredClone(f.state().homeShopUnitPrice),
            price = f.state().player.attr_infos.attrs.find((r) => r.attr_id === 103).attr_val
        call('ShopBuyItems', buy(2010110))
        assert.deepEqual(f.state().homeShopUnitPrice, unknown, 'future optional statistics are preserved')
        assert.equal(
            BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === 103).attr_val),
            BigInt(price) - 160n,
        )
        assert.deepEqual(current(), claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
