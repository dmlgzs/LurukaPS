import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { refreshWindow } from './shops.js'
import { mallConditions } from './mall-conditions.js'
import { mallTableRow, mallSchedule } from './mall-schedule.js'
import { mallBeginTimeRefreshWindow } from './mall-time-policy.js'
export class MallCatalog {
    constructor(tables) {
        this.tables = tables
        this.shops = new Map(tables.get('mall_shop').map((x) => [x.shopId, x]))
        this.pay = new Map(tables.get('mall_pay_goods').map((x) => [x.goodsId, mallTableRow('mall_pay_goods', x)]))
        this.diamond = new Map(tables.get('mall_goods').map((x) => [x.goodsId, x]))
    }
    rechargeSnapshot(state) {
        // ShopStore.HandleGetRechargeDiamondInfo clears the cache and zips
        // both lists by index. Unpurchased products still need a zero time.
        if (!this.rechargeIds) {
            const rows = this.tables.get('mall_recharge_diamond').toSorted((a, b) => b.order - a.order)
            const ids = rows.map((r) => r.purchaseSdkID)
            ensure(
                new Set(ids).size === ids.length &&
                    rows.every(
                        (r) =>
                            Number.isSafeInteger(r.order) &&
                            Number.isSafeInteger(r.purchaseSdkID) &&
                            r.purchaseSdkID > 0 &&
                            this.tables.find('purchase_sdk', r.purchaseSdkID),
                    ),
                'Invalid recharge catalogue',
                ErrorCode.MallConfigError,
            )
            this.rechargeIds = ids
        }
        const times = new Map()
        const records = state.mall?.recharges ?? []
        ensure(Array.isArray(records), 'Malformed recharge history', ErrorCode.GameConfig)
        for (const row of records) {
            const id = row?.purchase_sdk_id
            if (!this.rechargeIds.includes(id)) continue
            const raw = row.first_recharge_time
            ensure(
                !times.has(id) &&
                    (typeof raw === 'string' || Number.isSafeInteger(raw)) &&
                    /^(0|[1-9]\d*)$/.test(String(raw)) &&
                    BigInt(raw) <= 0xffffffffffffffffn,
                'Invalid first recharge time or duplicate product',
                ErrorCode.GameConfig,
            )
            times.set(id, String(raw))
        }
        return {
            purchase_sdk_id_list: [...this.rechargeIds],
            first_recharge_time_list: this.rechargeIds.map((id) => times.get(id) ?? '0'),
        }
    }
    purchaseCount(isPay, row, state, period) {
        const record = state.mall?.purchases?.[`${isPay ? 'pay' : 'diamond'}:${row.goodsId}`]
        return record && ([1, 6].includes(row.refreshType) || record.period === period.start) ? record.count : 0
    }
    goods(isPay, id, state, now, { period: purchasePeriod, batch } = {}) {
        const row = (isPay ? this.pay : this.diamond).get(id)
        ensure(row, 'Unknown mall goods', ErrorCode.MallGoodsNotExist)
        const { start, end } = mallSchedule(this.tables, row.timelimit, undefined, batch)
        const period = purchasePeriod ?? this.window(row, now, batch)
        const condition = mallConditions(this.tables, state, row.commonCondition)
        return {
            is_pay_goods: isPay,
            goods_id: id,
            begin_time: String(start),
            end_time: String(end),
            curr_purchase_num: this.purchaseCount(isPay, row, state, period),
            reset_time: String(period.end),
            unlock_cond_id: condition.ids,
            unlock_progress: condition.progress,
            // ShopStore ignores this flag without process IDs. Unconditional
            // goods send false, while static-only conditions still send true.
            is_all_cond_done: !!row.commonCondition && condition.processPassed,
        }
    }
    window(row, now, batch) {
        if (row.refreshType === 6) return mallBeginTimeRefreshWindow(this.tables, row, undefined, batch)
        if (row.refreshType === 0 || row.refreshType === 1) return { start: 0, end: 0 }
        const key = batch && JSON.stringify([row.refreshType, row.refreshTypeParam])
        if (batch?.periods.has(key)) return batch.periods.get(key)
        let refreshTypeParam = row.refreshTypeParam
        if (row.refreshType === 4 && String(refreshTypeParam).includes('|')) {
            const parts = String(refreshTypeParam).split('|').map(Number)
            ensure(parts.length === 3 && parts.every(Number.isInteger), 'Invalid mall refresh time')
            refreshTypeParam = parts[0] * 10000 + parts[1] * 100 + parts[2]
        }
        const hour = [3, 5].includes(row.refreshType)
            ? Number(this.tables.get('game').find((entry) => entry.title === 'DAILY_REFRESH_TIME')?.value)
            : 4
        ensure(Number.isInteger(hour) && hour >= 0 && hour < 24, 'Invalid mall reset hour', ErrorCode.GameConfig)
        const period = refreshWindow({ ...row, refreshTypeParam }, now, hour)
        batch?.periods.set(key, period)
        return period
    }
    // The 1.1 client builds a unique list of shop IDs. Keep first-seen
    // order and share only period and schedule lookups within this request.
    batchList(isPay, shopIds, state, now) {
        const options = { batch: { periods: new Map() } }
        const rows = []
        for (const id of new Set(shopIds)) {
            // A zero ID on the legacy single query means the whole catalogue.
            // An absent shop must never expand to that in a batch.
            const known = id > 0 && this.shops.has(id)
            const goods = known ? this.list(isPay, id, 0, state, now, options) : []
            const row = isPay
                ? { pay_shop_id: id, pay_goods_id: 0, pay_goods_list: goods }
                : { diamond_shop_id: id, diamond_goods_list: goods }
            if (!known) row.errcode = ErrorCode.MallShopNotExist
            rows.push(row)
        }
        return rows
    }
    list(isPay, shopId, goodsId, state, now, options = { batch: { periods: new Map() } }) {
        const catalog = isPay ? this.pay : this.diamond
        let ids
        if (shopId) {
            const shop = this.shops.get(shopId)
            ensure(shop, 'Unknown mall shop', ErrorCode.MallShopNotExist)
            ids = String(isPay ? shop.goodsListPurchase : shop.goodsList)
                .split('|')
                .filter(Boolean)
                .map(Number)
        } else ids = [...catalog.keys()]
        if (goodsId) {
            ensure(ids.includes(goodsId), 'Mall goods do not belong to shop', ErrorCode.MallGoodsNotExist)
            ids = [goodsId]
        }
        return ids.map((id) => this.goods(isPay, id, state, now, options))
    }
}
