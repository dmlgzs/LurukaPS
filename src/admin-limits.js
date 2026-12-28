import { AdminMailError } from './admin-mail.js'
import { GameError } from './handlers/common.js'
import { MallCatalog } from './mall.js'
import { novicePackGoodsId } from './novice-pack.js'
import { markAchievementSource } from './dirty-rows.js'
import { refreshWindow } from './shops.js'
import { setStaminaPurchases, staminaAttributes, staminaPurchases } from './stamina.js'
import { prepareWeeklyQuota, weeklyQuotaView } from './weekly-dungeons.js'
import { setWorldBossUses, worldBossUses } from './world-boss-daily.js'

const ALL = 'all'
const categories = [
    {
        key: 'boss',
        name: '每日首领',
        note: '次数恢复后，首领按自身的刷新时间重新出现；当前地图里已隐藏的首领，重新进入地图后出现。',
    },
    { key: 'weekly', name: '周本奖励', note: '只恢复本周领取奖励的次数，通关记录和星数不变。' },
    { key: 'stamina', name: '体力购买', note: '只恢复今天的购买次数，价格也回到对应的档位；体力不变。' },
    { key: 'shop', name: '商店限购', note: '包含永久限购的商品。已买到的物品和花费不变。' },
    {
        key: 'mall',
        name: '商城限购',
        note: '包含永久限购的商品。已买到的物品和花费不变；玩家在线时需重新打开商城。按登录天数领奖的礼包不在此列。',
    },
]
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
// Damaged or unsupported records are left out, so the others stay editable.
function readable(read, fallback) {
    try {
        return read()
    } catch (error) {
        if (!(error instanceof GameError)) throw error
        return fallback
    }
}

// Purchases and attempts one player has used up in their current period. Only
// used ones are listed, and the count can only be lowered.
export class AdminLimits {
    constructor(gm) {
        this.game = gm.game
        this.tables = gm.game.tables
        this.mallCatalog = new MallCatalog(this.tables)
    }
    rows() {
        return [{ id: ALL, name: '全部次数' }, ...categories.map(({ key, name }) => ({ id: key, name }))]
    }
    // Each entry: key, label, limit, used and `set`, which stores a lower count.
    entries(state, category, now) {
        const list = category === ALL ? categories.map(({ key }) => key) : [category]
        return list.flatMap((key) => readable(() => this[key](state, now), [])).filter((entry) => entry.used > 0)
    }
    boss(state, now) {
        return worldBossUses(this.tables, state, now).map(({ key, map, enemy, count, limit }) => ({
            key: 'boss:' + key,
            label: this.tables.find('enemy', enemy)?.name || `首领 ${enemy}`,
            group: this.tables.find('world_city', map)?.city || `地图 ${map}`,
            limit,
            used: count,
            set: (left) => setWorldBossUses(state, key, left, now),
        }))
    }
    weekly(state, now) {
        const { ledger, periodStart, amount, limit, q } = weeklyQuotaView(this.tables, state, now)
        const fresh = amount === undefined || (ledger && periodStart > ledger.periodStart)
        return [
            {
                key: 'weekly',
                label: '周本奖励领取次数',
                limit,
                used: fresh || amount >= BigInt(limit) ? 0 : limit - Number(amount),
                set: (used) => {
                    prepareWeeklyQuota(this.tables, state, now)
                    const row = state.player.attr_infos.attrs.find((attr) => attr.attr_id === q.currencyId)
                    row.attr_val = String(limit - used)
                    return [{ ...row }]
                },
            },
        ]
    }
    stamina(state, now) {
        return [
            {
                key: 'stamina',
                label: '体力购买次数',
                limit: this.tables.get('stamina').length,
                used: staminaPurchases(this.tables, state, now),
                set: (count) => {
                    setStaminaPurchases(this.tables, state, count, now)
                    return staminaAttributes(state)
                },
            },
        ]
    }
    // An ended period keeps its count in the save, as tasks may still add up
    // what was bought. Goods that never refresh have no other period to go to.
    purchase(records, key, record, lifetime, count) {
        if (count) return { ...records, [key]: { ...record, count } }
        if (!lifetime) return { ...records, [key]: { ...record, period: 0 } }
        const { [key]: used, ...rest } = records
        return rest
    }
    shop(state, now) {
        const { catalog } = this.game.shops
        return Object.entries(state.shopPurchases ?? {}).flatMap(([key, record]) => {
            const [shopId, slotId] = key.split(':').map(Number),
                shop = catalog.shops.get(shopId),
                goods = catalog.goods.get(catalog.slots.get(slotId)?.slotParam)
            if (!shop || !(goods?.goodsNum > 0)) return []
            const period = readable(() => refreshWindow(goods, now, catalog.hour), null)
            if (!period || (goods.refreshType !== 1 && record.period !== period.start)) return []
            return {
                key: 'shop:' + key,
                label: goods.goodsName || `商品 ${goods.goodsId}`,
                group: shop.shopName || `商店 ${shopId}`,
                limit: goods.goodsNum,
                used: record.count,
                shopId,
                set: (count) => {
                    markAchievementSource(state, 'shop-clear')
                    state.shopPurchases = this.purchase(
                        state.shopPurchases,
                        key,
                        record,
                        goods.refreshType === 1,
                        count,
                    )
                },
            }
        })
    }
    mallShop(isPay, goodsId) {
        this.mallShops ??= new Map(
            [...this.mallCatalog.shops.values()].flatMap((shop) =>
                [
                    ['diamond', shop.goodsList],
                    ['pay', shop.goodsListPurchase],
                ].flatMap(([kind, list]) =>
                    String(list ?? '')
                        .split('|')
                        .filter(Boolean)
                        .map((id) => [`${kind}:${id}`, shop.shopName]),
                ),
            ),
        )
        return this.mallShops.get(`${isPay ? 'pay' : 'diamond'}:${goodsId}`)
    }
    mall(state, now) {
        const catalog = this.mallCatalog
        const novice = readable(() => novicePackGoodsId(this.tables), 0)
        return Object.entries(state.mall?.purchases ?? {}).flatMap(([key, record]) => {
            const [kind, id] = key.split(':'),
                isPay = kind === 'pay',
                goodsId = Number(id),
                goods = (isPay ? catalog.pay : catalog.diamond).get(goodsId)
            // The login gift pack refuses a save without the purchase it came from.
            if (!(goods?.goodsNum > 0) || (isPay && goodsId === novice)) return []
            const period = readable(() => catalog.window(goods, now), null)
            if (!period) return []
            return {
                key: 'mall:' + key,
                label: goods.goodsName || `商品 ${goodsId}`,
                group: this.mallShop(isPay, goodsId) || '其他',
                limit: goods.goodsNum,
                used: catalog.purchaseCount(isPay, goods, state, period),
                set: (count) => {
                    const lifetime = [1, 6].includes(goods.refreshType) || !period.start
                    state.mall = {
                        ...state.mall,
                        purchases: this.purchase(state.mall.purchases, key, record, lifetime, count),
                    }
                },
            }
        })
    }
    values(state, { id }, now) {
        return Object.fromEntries(this.entries(state, id, now).map(({ key, used }) => [key, used]))
    }
    brief(state, row) {
        const now = this.game.clock(),
            used = this.entries(state, row.id, now).length
        return { key: row.id, configId: row.id, name: row.name, detail: used ? `${used} 项已使用` : '没有已使用的次数' }
    }
    detail(state, row) {
        const now = this.game.clock(),
            entries = this.entries(state, row.id, now),
            brief = this.brief(state, row)
        const used = (key) => this.entries(state, key, now).length
        return {
            ...brief,
            values: this.values(state, row, now),
            fields:
                row.id === ALL
                    ? []
                    : entries.map(({ key, label, group, limit, used }) => ({
                          key,
                          label: `${label}（已用，上限 ${limit}）`,
                          type: 'number',
                          min: 0,
                          max: used,
                          ...(group ? { group } : {}),
                      })),
            canEdit: true,
            deleteReason: entries.length ? '' : '当前没有已使用的次数',
            deleteLabel: row.id === ALL ? '恢复全部次数' : `恢复${row.name}次数`,
            onlineDelete: true,
            note:
                row.id === ALL
                    ? `一次恢复以下各类：${categories.map(({ key, name }) => `${name} ${used(key)} 项`).join('、')}。已获得的物品、奖励和花费都不变。`
                    : `改小表示退回次数，0 为全部恢复。${categories.find(({ key }) => key === row.id).note}`,
        }
    }
    // `changes` null restores everything in the category.
    apply(state, row, changes, context) {
        const now = context?.now ?? this.game.clock(),
            entries = this.entries(state, row.id, now),
            attrs = [],
            shops = new Set()
        check(entries.length, '当前没有已使用的次数', 409)
        check(
            Object.keys(changes ?? {}).every((name) => entries.some(({ key }) => key === name)),
            '次数已变化，请重新读取',
            409,
        )
        const chosen = changes ? entries.filter(({ key }) => Object.hasOwn(changes, key)) : entries,
            summary = []
        for (const { key, label, group, used, shopId, set } of chosen) {
            const count = changes ? changes[key] : 0
            check(Number.isSafeInteger(count) && count >= 0 && count <= used, `「${label}」的已用次数应为 0 至 ${used}`)
            if (count === used) continue
            attrs.push(...(set(count) ?? []))
            if (shopId) shops.add(shopId)
            summary.push([group ? `${group} · ${label}` : label, `已用 ${used} → ${count}`])
        }
        check(summary.length, '没有修改次数')
        if (context) this.publish(context, attrs, shops)
        return summary
    }
    publish(context, attrs, shops) {
        const { state, now } = context
        if (attrs.length) context.pushBefore('CSProtoSyncPlayerData', { attr_infos: { attrs } })
        for (const id of shops) {
            // A shop that has closed since cannot be opened by the player either.
            const shop_info = readable(() => this.game.shops.catalog.info(id, state, now), null)
            if (shop_info) context.pushBefore('SCProtoShopInfoSync', { shop_id: id, shop_info })
        }
    }
}
