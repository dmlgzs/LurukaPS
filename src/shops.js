import { ordinaryGoodsPricing } from './shop-pricing.js'
import ptShop from '../configs/pt-shop-availability.json' with { type: 'json' }
import refreshPolicy from '../configs/shop-refresh-policy.json' with { type: 'json' }
import { activityWindow } from './activity-access.js'
import { jiyiOperations } from './jiyi-pavillion.js'
import { completedGrowupEndingCount } from './shop-conditions.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { configTime, staticTimeRow } from './time-definitions.js'
export { configTime } from './time-definitions.js'
const zone = 8 * 3600
export function refreshWindow(goods, now, hour = 4) {
    const local = new Date((now + zone) * 1000),
        y = local.getUTCFullYear(),
        mo = local.getUTCMonth(),
        d = local.getUTCDate()
    let start, end
    const at = (year, month, day, h = hour, mi = 0, s = 0) => Date.UTC(year, month, day, h, mi, s) / 1000 - zone
    switch (goods.refreshType) {
        case 1:
            return { start: 0, end: 0 }
        // Fixed periods of the given number of minutes.
        case 2: {
            const period = Number(goods.refreshTypeParam) * 60,
                anchor = configTime(refreshPolicy.periodAnchor)
            ensure(Number.isSafeInteger(period) && period > 0, 'Invalid shop refresh period', ErrorCode.GameConfig)
            start = anchor + Math.floor((now - anchor) / period) * period
            end = start + period
            break
        }
        case 3: {
            const day = Number(goods.refreshTypeParam)
            ensure(
                Number.isInteger(day) && day >= 1 && day <= 28,
                'Unsupported monthly reset day',
                ErrorCode.GameConfig,
            )
            start = at(y, mo, day)
            if (now < start) {
                end = start
                start = at(y, mo - 1, day)
            } else end = at(y, mo + 1, day)
            break
        }
        case 4: {
            const raw = Number(goods.refreshTypeParam),
                h = Math.floor(raw / 10000),
                mi = Math.floor(raw / 100) % 100,
                s = raw % 100
            ensure(
                Number.isInteger(raw) && h >= 0 && h < 24 && mi < 60 && s < 60,
                'Invalid daily reset time',
                ErrorCode.GameConfig,
            )
            start = at(y, mo, d, h, mi, s)
            if (now < start) start -= 86400
            end = start + 86400
            break
        }
        case 5: {
            const weekday = Number(goods.refreshTypeParam)
            ensure(
                Number.isInteger(weekday) && weekday >= 1 && weekday <= 7,
                'Invalid weekly reset day',
                ErrorCode.GameConfig,
            )
            const today = local.getUTCDay() || 7
            start = at(y, mo, d) - ((today - weekday + 7) % 7) * 86400
            if (now < start) start -= 604800
            end = start + 604800
            break
        }
        default:
            ensure(false, 'Unsupported shop refresh type', ErrorCode.InvalidProtoID)
    }
    return { start, end }
}
function conditionProgress(text, state) {
    if (!text) return { open: true, values: [] }
    const values = [],
        checks = []
    for (const entry of String(text).split('|')) {
        const parts = entry.split('#').map(Number),
            [id, target, required] = parts
        let value = 0,
            known = true
        if (id === 2004 && parts.length === 2 && Number.isSafeInteger(target) && target > 0)
            value = state.player.basic_info.lv
        else if (id === 2007 && parts.length === 2 && Number.isSafeInteger(target) && target > 0)
            value = (state.taskRecords || []).some((t) => t.task_id === target && t.count > 0) ? target : 0
        else if (id === 16011 && parts.length === 2 && Number.isSafeInteger(target) && target > 0)
            value = jiyiOperations(state)
        else if (
            id === 80003 &&
            parts.length === 3 &&
            Number.isSafeInteger(target) &&
            target > 0 &&
            Number.isSafeInteger(required) &&
            required > 0
        )
            value = completedGrowupEndingCount(state, target)
        else known = false
        values.push(value)
        checks.push(known && value >= (id === 80003 ? required : target))
    }
    return { open: checks.every(Boolean), values }
}
// LOCAL: the new PT shop has no dates of its own and follows its activity,
// including an opening set in the panel. Dates in the tables come first.
function ptShopWindow(tables, limitId, now) {
    if (!ptShop.schedule.timeIds.includes(limitId)) return null
    const activity = tables.get('game_events')?.find((row) => row.id === ptShop.schedule.activity)
    if (activity?.ptShopId !== ptShop.group) return null
    const { start_time, end_time } = activityWindow(tables, activity, now)
    return { start: start_time, end: end_time }
}
export function ptShopCommonTimes(tables, now) {
    return ptShop.schedule.timeIds.flatMap((time_id) => {
        const window = ptShopWindow(tables, time_id, now)
        return window ? [{ time_id, start_time: String(window.start), end_time: String(window.end) }] : []
    })
}
export class ShopCatalog {
    constructor(tables) {
        this.tables = tables
        this.shops = new Map(tables.get('shop').map((s) => [s.shopId, s]))
        this.slots = new Map(tables.get('shop_slot').map((s) => [s.slotId, s]))
        this.goods = new Map(tables.get('goods').map((g) => [g.goodsId, g]))
        this.hour = Number(tables.get('game').find((x) => x.title === 'DAILY_REFRESH_TIME')?.value ?? 4)
        this.refreshWarnings = new Set()
    }
    // 6077 contains closed group IDs, not subshop IDs or personal unlocks.
    // The table provider lives for the process. Resolve the linkage only once.
    closedShopGroups() {
        if (this.closedGroups) return this.closedGroups
        const group = this.tables.get('shop_group').find((row) => row.shopGroupId === ptShop.group)
        const shops = String(group?.shopList ?? '')
            .split('|')
            .map(Number)
        const ready =
            group &&
            ptShop.shops.every((id) => shops.includes(id)) &&
            shops.every((id) => {
                const shop = this.shops.get(id)
                if (shop?.groupId !== ptShop.group || !this.schedule(shop, true)) return false
                const { ids } = this.members(shop)
                return (
                    ids.length > 0 &&
                    ids.every((slotId) => {
                        const slot = this.slots.get(slotId)
                        const goods = slot?.slotType === 1 && this.goods.get(slot.slotParam)
                        return goods?.item && goods.costId && this.schedule(goods, true)
                    })
                )
            })
        this.closedGroups = Object.freeze(ready ? [] : [ptShop.group])
        return this.closedGroups
    }
    // 6076 registers the next stock boundary, independent of purchases and
    // personal unlocks. A mixed shop can have daily, weekly and monthly slots.
    refreshCalendar(now) {
        const cached = this.calendar
        if (cached && now >= cached.from && now < cached.next) return cached
        const data = [],
            windows = new Map()
        let next = Infinity
        for (const shop of this.shops.values()) {
            try {
                const items = this.members(shop)
                    .ids.map((id) => this.slots.get(id))
                    .filter((slot) => slot?.slotType === 1)
                    .map((slot) => this.goods.get(slot.slotParam))
                    .filter((goods) => goods && goods.refreshType !== 1)
                if (!items.length) continue
                const period = this.schedule(shop)
                if (period.end && now >= period.end) continue
                if (now < period.start) {
                    next = Math.min(next, period.start)
                    continue
                }
                let deadline = Infinity
                for (const item of items) {
                    const schedule = this.schedule(item, true)
                    if (!schedule) continue
                    const { start, end } = schedule
                    if (end && now >= end) continue
                    if (now < start) {
                        next = Math.min(next, start)
                        continue
                    }
                    const key = item.refreshType + ':' + item.refreshTypeParam
                    if (!windows.has(key)) windows.set(key, refreshWindow(item, now, this.hour).end)
                    deadline = Math.min(deadline, windows.get(key), end || Infinity, period.end || Infinity)
                }
                if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > 0xffffffff) continue
                data.push({ shop_id: shop.shopId, begin_time: 0, end_time: deadline, shop_items: [] })
                next = Math.min(next, deadline)
            } catch (error) {
                // An unsupported period cannot prevent login. The regular
                // query and purchase handlers still enforce their own checks.
                if (![ErrorCode.GameConfig, ErrorCode.InvalidLogic, ErrorCode.InvalidProtoID].includes(error.code))
                    throw error
                if (!this.refreshWarnings.has(shop.shopId)) {
                    this.refreshWarnings.add(shop.shopId)
                    console.warn('[shop-refresh]', { shopId: shop.shopId, reason: error.message })
                }
            }
        }
        return (this.calendar = { from: now, next, payload: { data } })
    }
    members(shop) {
        this.slotLists ??= new WeakMap()
        const saved = this.slotLists.get(shop)
        if (saved && saved.source === shop.goodsList) return saved
        const ids = String(shop.goodsList || '')
            .split('|')
            .filter(Boolean)
            .map(Number)
        const list = { source: shop.goodsList, ids, slots: new Set(ids) }
        this.slotLists.set(shop, list)
        return list
    }
    schedule(row, allowMissing = false, now = 0) {
        const launch = row.launchType ?? 0
        ensure(Number.isInteger(launch) && launch >= 0, 'Invalid shop launch type', ErrorCode.GameConfig)
        ensure([0, 1].includes(launch), 'Shop launch type is not supported', ErrorCode.InvalidLogic)
        const limitId = row.timelimit ?? 0
        ensure(Number.isInteger(limitId) && limitId >= 0, 'Invalid shop time limit reference', ErrorCode.GameConfig)
        const limit = limitId ? staticTimeRow(this.tables, limitId) : undefined
        // Missing exported calendar rows may use the shop/goods' own explicit
        // dates. Do not invent or extend an activity's open period.
        const startText = limit?.startTime || row.startTime
        const endText = limit?.endTime || row.endTime
        if (limitId && !startText && !endText) {
            const followed = ptShopWindow(this.tables, limitId, now)
            if (followed) return followed
            // PageNPCShop.CheckCanShow and ShopStore.OnCheckLockStatus show and
            // sell goods whose time is unknown, so there is no limit to enforce.
            // The PT shop button does need its time and stays closed without one.
            if (!ptShop.schedule.timeIds.includes(limitId)) return { start: 0, end: 0 }
            ensure(allowMissing, 'Shop schedule configuration unavailable', ErrorCode.GameConfig)
            return null
        }
        const start = configTime(startText),
            end = configTime(endText)
        ensure(!start || !end || start < end, 'Invalid shop schedule interval', ErrorCode.GameConfig)
        return { start, end }
    }
    shop(id, state, now) {
        const shop = this.shops.get(id)
        if (shop?.groupId === ptShop.group || ptShop.shops.includes(id))
            ensure(!this.closedShopGroups().length, 'PT shop is not open', ErrorCode.ShopNotOpen)
        ensure(shop, 'Unknown shop', ErrorCode.ShopConfNotExist)
        ensure(conditionProgress(shop.unlockCondition, state).open, 'Shop is locked', ErrorCode.ShopNotOpen)
        const { start, end } = this.schedule(shop, false, now)
        const open = (!start || now >= start) && (!end || now < end)
        return { config: shop, start, end, open }
    }
    item(shop, id, state, now, listing = false) {
        ensure(this.members(shop).slots.has(id), 'Slot does not belong to this shop')
        const slot = this.slots.get(id)
        ensure(slot?.slotType === 1, 'Unsupported shop slot type', ErrorCode.InvalidProtoID)
        const goods = this.goods.get(slot.slotParam)
        ensure(goods, 'Missing shop goods', ErrorCode.ShopGoodsConfNotExist)
        const schedule = this.schedule(goods, listing, now)
        if (!schedule) return null
        const pricing = ordinaryGoodsPricing(goods)
        const { start, end } = schedule
        const window = refreshWindow(goods, now, this.hour),
            key = `${shop.shopId}:${id}`,
            record = state.shopPurchases?.[key]
        const bought = record && (goods.refreshType === 1 || record.period === window.start) ? record.count : 0
        ensure(Number.isInteger(goods.goodsNum) && goods.goodsNum >= -1, 'Invalid shop stock', ErrorCode.GameConfig)
        const inTime = (!start || now >= start) && (!end || now < end)
        const unlock = conditionProgress(goods.commonCondition, state)
        return {
            goods,
            pricing,
            key,
            window,
            bought,
            in_time: inTime,
            unlocked: unlock.open,
            open: inTime && unlock.open,
            wire: {
                slot_id: id,
                goods_id: goods.goodsId,
                // goodsNum is signed in the table but ShopItem uses uint32.
                // Preserve the unlimited stock sentinel without changing buy limits.
                shop_store_num: goods.goodsNum === -1 ? 0xffffffff : goods.goodsNum,
                buy_times: bought,
                dead_time: window.end,
                begin_time: start,
                end_time: end,
                unlock_progress: unlock.values,
            },
        }
    }
    info(id, state, now) {
        const shop = this.shop(id, state, now)
        const items = []
        if (shop.open) {
            for (const slot of this.members(shop.config).ids) {
                const item = this.item(shop.config, slot, state, now, true)
                if (item) items.push(item.wire)
            }
        }
        // Permanent shops have a historical launch date in the table.
        // Enforce it above, but don't advertise it as a timed offer to the UI.
        const permanent = !shop.config.launchType && !shop.config.timelimit && !shop.end
        return {
            shop_id: id,
            shop_items: items,
            begin_time: permanent && shop.open ? 0 : shop.start,
            end_time: shop.end,
        }
    }
}
