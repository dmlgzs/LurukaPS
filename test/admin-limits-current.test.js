import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { recordLimitedBossDefeat, worldBossDailySnapshot } from '../src/world-boss-daily.js'
import { setStaminaPurchases, staminaPurchases } from '../src/stamina.js'
import { novicePackGoodsId } from '../src/novice-pack.js'
import { prepareWeeklyQuota } from '../src/weekly-dungeons.js'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const SHOP = 1110
const DAILY = 1110006 // 20 a day
const LIFETIME = 1110005 // 10 for good
const boss = { map_id: 100, object_id: 200585, enemy_pack_id: 400069, enemy_id: 400069 }

function use(game, state) {
    const now = game.clock()
    state.player.basic_info.gold = 1000000
    // Only a login creates the balance.
    state.player.attr_infos.attrs.push({ attr_id: 3, attr_val: '10' })
    setStaminaPurchases(game.tables, state, 2, now)
    prepareWeeklyQuota(game.tables, state, now)
    state.player.attr_infos.attrs.find((row) => row.attr_id === 104).attr_val = '1'
    for (let generation = 1; generation <= 3; generation++)
        assert(
            recordLimitedBossDefeat(game.tables, state, {
                ...boss,
                actor_guid: '1',
                runtime_epoch: 'test',
                generation,
                time: now,
            }),
        )
    state.mall = {
        ...state.mall,
        purchases: { 'diamond:20301': { period: game.shops.catalog.refreshCalendar(now).from, count: 1 } },
    }
}
const buy = (client, slot, times) =>
    client.call('ShopBuyItems', { shop_id: SHOP, items: [{ slot_id: slot, goods_id: slot, times }] })

test('an online player gets used purchases and attempts back without relogging', async (t) => {
    const f = await adminPanelFixture(t),
        { game } = f.server,
        name = 'admin-limits-online',
        id = f.create(name, (state) => use(game, state)),
        client = await f.join(name)
    assert.equal((await buy(client, DAILY, 20)).frame.error, 0)
    assert.equal((await buy(client, LIFETIME, 10)).frame.error, 0)
    assert.equal((await buy(client, DAILY, 1)).frame.error, ErrorCode.ShopGoodsConfLimit)

    const { items } = await f.list(id, 'limits')
    assert.deepEqual(
        items.map((row) => row.key),
        ['all', 'boss', 'weekly', 'stamina', 'shop', 'mall'],
    )
    const shop = await f.item(id, 'limits', 'shop')
    assert.deepEqual(shop.values, { [`shop:${SHOP}:${DAILY}`]: 20, [`shop:${SHOP}:${LIFETIME}`]: 10 })
    assert(shop.fields.every((field) => !field.onlineReason))

    // One item only, and only downwards.
    const above = await f.change(id, 'limits', 'shop', { [`shop:${SHOP}:${DAILY}`]: 21 })
    assert.equal(above.status, 400)
    const one = await f.change(id, 'limits', 'shop', { [`shop:${SHOP}:${DAILY}`]: 15 })
    assert.equal(one.status, 200, JSON.stringify(one.data))
    assert.equal((await buy(client, DAILY, 6)).frame.error, ErrorCode.ShopGoodsConfLimit)
    assert.equal((await buy(client, DAILY, 5)).frame.error, 0)

    const before = structuredClone(f.state(id)),
        all = await f.change(id, 'limits', 'all', 'delete')
    assert.equal(all.status, 200, JSON.stringify(all.data))
    assert.equal(all.data.sync, 'enqueued')
    assert(all.summary.length >= 5, JSON.stringify(all.summary))
    const after = f.state(id),
        now = game.clock()
    assert.equal(staminaPurchases(game.tables, after, now), 0)
    assert.equal(
        worldBossDailySnapshot(game.tables, after, boss.map_id, now).find((row) => row.boss_id === boss.enemy_id)
            .refresh_count,
        0,
    )
    // Everything else, including what was bought and spent, stays.
    assert.equal(after.player.basic_info.gold, before.player.basic_info.gold)
    assert.deepEqual(after.player.sbag_infos, before.player.sbag_infos)
    assert.equal((await f.item(id, 'limits', 'all')).deleteReason, '当前没有已使用的次数')

    await client.barrier()
    const info = f.received(client, 'SCProtoShopInfoSync').at(-1)
    assert.equal(info.shop_id, SHOP)
    for (const slot of [DAILY, LIFETIME])
        assert.equal(info.shop_info.shop_items.find((row) => row.slot_id === slot).buy_times, 0)
    const attrs = new Map(
        f
            .received(client, 'CSProtoSyncPlayerData')
            .flatMap((row) => row.attr_infos?.attrs ?? [])
            .map((row) => [row.attr_id, Number(row.attr_val)]),
    )
    assert.equal(attrs.get(200031), 0)
    assert(attrs.get(104) > 1)
    assert.equal((await buy(client, DAILY, 20)).frame.error, 0)
    assert.equal((await buy(client, LIFETIME, 10)).frame.error, 0)
})

test('offline restores survive storage, and ended periods and the login gift pack are left alone', async (t) => {
    const f = await adminPanelFixture(t),
        { game, store } = f.server,
        name = 'admin-limits-offline',
        id = f.create(name, (state) => {
            use(game, state)
            state.shopPurchases = { [`${SHOP}:${DAILY}`]: { period: 1, count: 20 } }
            state.mall.purchases = {
                'pay:20101': { period: 0, count: 1 },
                [`pay:${novicePackGoodsId(game.tables)}`]: { period: 0, count: 1 },
            }
        })
    assert.deepEqual((await f.item(id, 'limits', 'shop')).values, {})
    assert.deepEqual((await f.item(id, 'limits', 'mall')).values, { 'mall:pay:20101': 1 })
    const lowered = await f.change(id, 'limits', 'boss', { 'boss:100:400069': 1 })
    assert.equal(lowered.status, 200, JSON.stringify(lowered.data))
    assert.equal(f.state(id).worldBossDaily.records['100:400069'].count, 1)
    const all = await f.change(id, 'limits', 'all', 'delete')
    assert.equal(all.status, 200, JSON.stringify(all.data))
    assert.equal((await f.change(id, 'limits', 'all', 'delete')).status, 409)
    store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    assert.equal((await f.item(id, 'limits', 'all')).detail, '没有已使用的次数')
    assert.deepEqual(f.state(id).shopPurchases, { [`${SHOP}:${DAILY}`]: { period: 1, count: 20 } })
    assert.deepEqual(Object.keys(f.state(id).mall.purchases), [`pay:${novicePackGoodsId(game.tables)}`])
})
