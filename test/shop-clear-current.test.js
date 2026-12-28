import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ShopCatalog } from '../src/shops.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('current wandering-shop clear uses every finite current quota, rolls back the final buy and keeps its terminal after daily refresh', () => {
    const f = petModelFixture('shop-clear-current'),
        target = 1040003,
        shop = 1212,
        catalog = new ShopCatalog(f.tables),
        definition = catalog.shops.get(shop),
        slots = definition.goodsList.split('|').map(Number),
        last = slots.at(-1),
        current = () => f.state().achievements.entries[target],
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let now = 1800000000,
        peer = f.session
    f.game.clock = () => now
    const call = (name, data = {}) => f.call(name, data, peer)
    try {
        const model = achievementCatalogue(f.tables)
        assert(model.rules.get(target).supported)
        assert.deepEqual(model.rules.get(target).shopClearAlternative.shops, [1211, 1212, 1221, 1222])
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted valid quotas for earlier purchases in the current reset
            // window. Only the final remaining purchase is performed here.
            s.shopPurchases ??= {}
            for (const slot of slots) {
                const item = catalog.item(definition, slot, s, now)
                s.shopPurchases[item.key] = {
                    period: item.window.start,
                    count: item.goods.goodsNum - (slot === last ? 1 : 0),
                }
            }
            const final = catalog.item(definition, last, s, now)
            grantRewards(f.tables, s, final.pricing.costs)
            grantRewards(
                f.tables,
                s,
                parseRewards(final.goods.item).map((r) => ({ ...r, itemnum: r.itemnum * 10 })),
            )
            s.achievements.entries[target] = { value: 1, finishTime: 0, claimed: false }
        })
        call('ShopInfoReq', { shop_id: shop })
        assert.equal(
            current().value,
            0,
            'an owned reward and an unfinished full UI value cannot empty the remaining stock',
        )
        assert.equal(current().finishTime, 0)
        const item = catalog.item(definition, last, f.state(), now),
            request = { shop_id: shop, items: [{ slot_id: last, goods_id: item.goods.goodsId, times: 1 }] },
            before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('shop-clear-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('ShopBuyItems', request), /shop-clear-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const bought = call('ShopBuyItems', request),
            infoEntry = f.protocol.byName.get('SCProtoShopInfoSync'),
            info = f.protocol.decode(infoEntry.rsp, bought.find((p) => p.id === infoEntry.id).payload)
        assert(info.shop_info.shop_items.every((r) => r.buy_times >= r.shop_store_num))
        assert.equal(current().value, 1)
        assert(current().finishTime > 0)
        const recoverable = structuredClone(f.state())
        recoverable.achievements.entries[target] = { value: 1, finishTime: 0, claimed: false }
        const recovered = achievementSnapshot(f.tables, recoverable, now).achievements.find((r) => r.id === target)
        assert.deepEqual(recovered.count, [1])
        assert.equal(
            recovered.finish_time,
            String(now),
            'current sold-out quotas prove completion without inventing an earlier cycle',
        )
        const terminal = structuredClone(current())
        assert.throws(
            () => call('ShopBuyItems', request),
            (e) => e.code === ErrorCode.ShopGoodsConfLimit,
        )
        assert.deepEqual(current(), terminal)
        call('AchievementReward', { u32: target })
        assert.equal(current().claimed, true)
        const claimed = structuredClone(current())
        call('AchievementReward', { u32: target })
        assert.deepEqual(current(), claimed)
        now += 86400
        const refreshed = call('ShopInfoReq', { shop_id: shop }),
            fresh = f.protocol.decode(infoEntry.rsp, refreshed.find((p) => p.id === infoEntry.id).payload)
        for (const row of fresh.shop_info.shop_items) {
            const goods = catalog.goods.get(row.goods_id)
            assert.equal(row.buy_times, goods.refreshType === 1 ? goods.goodsNum : 0)
        }
        assert.deepEqual(current(), claimed)
        const unknownHistory = structuredClone(f.state())
        unknownHistory.achievements.entries[target] = { value: 1, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(f.tables, unknownHistory, now).achievements.find((r) => r.id === target).count,
            [0],
            'stale full daily quotas do not reconstruct an unrecorded earlier clear',
        )
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(current(), claimed)
        assert.deepEqual(JSON.parse(disk().state).achievements.entries[target], claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
