import policy from '../configs/growup-finance-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { growupActiveEffects, growupDefinitions } from './growup-definition-index.js'
import { growupFinanceState, spendGrowupMoney, growupShopDebtTerms, addGrowupShopDebt } from './growup-finance.js'
import { growupShopBenefit, growupShopBenefitAvailable, applyGrowupShopBenefits } from './growup-shop-benefits.js'
import { boundedSet } from './combat-state.js'
import { localGrowupShopTypes } from './growup-shop-availability.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const ids = (text) => String(text).split('|').filter(Boolean).map(Number)
const caches = new WeakMap()
const displayedStock = new WeakMap()
function definitions(tables, id) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    if (!cache.has(id)) {
        const shops = tables.get('game_events_cul_shoptype').filter((row) => row.systemId === id),
            subtypes = tables.get('game_events_cul_goodstype').filter((row) => row.systemId === id),
            goods = tables
                .get('game_events_cul_shop')
                .filter((row) => row.systemId === id)
                .sort((a, b) => a.id - b.id),
            locked = new Set(
                [...growupDefinitions(tables).effects.values()]
                    .filter((row) => row.type === 39)
                    .flatMap((row) => ids(row.param)),
            )
        cache.set(id, {
            shops,
            subtypes,
            goods,
            defaults: subtypes.filter((row) => !locked.has(row.id)).map((row) => row.id),
            shopUnlocks: new Map(
                shops.map((shop) => [
                    shop.id,
                    [
                        ...new Set(
                            goods
                                .filter((good) => good.type === shop.id && locked.has(good.goodstype))
                                .map((good) => good.goodstype),
                        ),
                    ],
                ]),
            ),
        })
    }
    return cache.get(id)
}
export function hasGrowupShop(tables, id) {
    return definitions(tables, id).shops.length > 0
}
function shopLedger(entry, id) {
    const g = entry.growup
    if (!entry.growupShop)
        entry.growupShop = { version: 1, system_id: id, run_guid: g.guid, day: 0, goods: [], counts: [], replies: {} }
    const ledger = entry.growupShop
    ensure(
        ledger.version === 1 &&
            ledger.system_id === id &&
            ledger.run_guid === g.guid &&
            uint(ledger.day) &&
            Array.isArray(ledger.goods) &&
            Array.isArray(ledger.counts) &&
            ledger.replies &&
            new Set(ledger.goods.map((row) => row.id)).size === ledger.goods.length &&
            ledger.goods.every(
                (row) =>
                    uint(row.id) &&
                    row.id > 0 &&
                    uint(row.start_sell_day) &&
                    row.start_sell_day > 0 &&
                    typeof row.is_sold === 'boolean' &&
                    (!row.is_sold || uint(row.sold_day)),
            ) &&
            new Set(ledger.counts.map((row) => row.sub_type)).size === ledger.counts.length &&
            ledger.counts.every((row) => uint(row.sub_type) && uint(row.cur_day_buy_times) && uint(row.cur_buy_times)),
        'Cultivation shop ledger is malformed',
        ErrorCode.GameConfig,
    )
    return ledger
}
export function growupShopPrice(tables, g, id, good) {
    let rate = 10000n
    for (const { effect } of growupActiveEffects(tables, g, id)) {
        if (effect.type !== 36) continue
        for (const tuple of effect.param.split('|')) {
            const [subtype, multiplier] = tuple.split('#').map(Number)
            ensure(uint(subtype) && uint(multiplier), 'Cultivation shop discount is malformed', ErrorCode.GameConfig)
            if (subtype === good.goodstype) rate = (rate * BigInt(multiplier)) / 10000n
        }
    }
    const price = Number((BigInt(good.cost) * rate) / 10000n)
    ensure(uint(price), 'Cultivation shop price overflow', ErrorCode.GameConfig)
    return price
}
function limits(tables, entry, id, subtype) {
    const g = entry.growup,
        base = definitions(tables, id).subtypes.find((row) => row.id === subtype)
    ensure(base, 'Cultivation shop subtype is unavailable', ErrorCode.GameConfig)
    let daily = base.limitbyday,
        total = base.limitbyall
    for (const { effect } of growupActiveEffects(tables, g, id)) {
        if (effect.type !== 47 && effect.type !== 48) continue
        const [key, amount] = effect.param.split('#').map(Number)
        if (key === subtype) {
            if (effect.type === 47) total += amount
            else daily += amount
        }
    }
    const added = entry.growupRuntime.shopLimitAdd?.[subtype] ?? {}
    daily += added.daily ?? 0
    total += added.total ?? 0
    ensure(uint(daily) && uint(total), 'Cultivation shop purchase limit overflow', ErrorCode.GameConfig)
    return { daily, total }
}
function allowed(tables, entry, id, good) {
    const g = entry.growup,
        def = definitions(tables, id),
        shop = def.shops.find((row) => row.id === good.type),
        unlocked = new Set([
            ...def.defaults,
            ...(entry.growupRuntime.shopUnlockedTypes ?? []),
            ...localGrowupShopTypes(tables, g, id),
        ]),
        shopUnlocks = def.shopUnlocks.get(good.type) ?? []
    // Introduction14201 and the current click handler require the deposit.
    // Unresolved benefit/debt references remain unavailable without payment.
    return (
        shop &&
        (!shopUnlocks.length || shopUnlocks.some((subtype) => unlocked.has(subtype))) &&
        (!good.debt ||
            (shop.iscredit &&
                policy.creditPurchase === 'deposit-now-balance-after-next-examination' &&
                growupShopDebtTerms(tables, id, good))) &&
        unlocked.has(good.goodstype) &&
        ids(good.staringId).includes(g.cur_starting_id) &&
        g.cur_growup_stage <= good.latesttime &&
        growupShopBenefitAvailable(g, growupShopBenefit(tables, good))
    )
}
// The client checks state for availability. A sale can leave is_sold true
// while the same listing remains buyable, without resetting start_sell_day.
function immediateRestock(g, good) {
    return (
        good.duration === 0 &&
        !good.debt &&
        policy.sameDayRestock.some(
            (row) =>
                row.systemId === good.systemId &&
                row.goodId === good.id &&
                row.startingId === g.cur_starting_id &&
                row.difficulty === (g.cur_starting_difficult_lv ?? 0),
        )
    )
}
function stockState(tables, entry, id, good, item) {
    const day = entry.growup.cur_growup_stage
    if (
        !allowed(tables, entry, id, good) ||
        day > good.latesttime ||
        (good.duration > 0 && day >= item.start_sell_day + good.duration)
    )
        return 3
    if (item.is_sold && (good.duration > 0 || (item.sold_day === day && !immediateRestock(entry.growup, good))))
        return 2
    return 1
}
function displayedStockState(tables, entry, id, good, item) {
    const state = stockState(tables, entry, id, good, item)
    return state === 1 && !displayedStock.get(entry.growupShop)?.has(good.id) ? 3 : state
}
export function prepareGrowupShop(tables, entry, id) {
    if (!entry.growup?.cur_starting_id || !hasGrowupShop(tables, id)) return null
    const ledger = shopLedger(entry, id),
        g = entry.growup,
        def = definitions(tables, id),
        day = g.cur_growup_stage
    ensure(
        policy.stock === 'eligible-id-order-up-to-table-capacity',
        'LOCAL cultivation stock policy is unavailable',
        ErrorCode.GameConfig,
    )
    if (ledger.day !== day) {
        for (const row of ledger.counts) row.cur_day_buy_times = 0
        ledger.day = day
        for (const item of ledger.goods) {
            const good = def.goods.find((row) => row.id === item.id)
            if (
                good?.duration === 0 &&
                item.is_sold &&
                item.sold_day < day &&
                item.start_sell_day <= item.sold_day &&
                !immediateRestock(g, good)
            )
                item.start_sell_day = day
        }
    }
    const live = (item) => {
        const row = def.goods.find((good) => good.id === item.id)
        return row && stockState(tables, entry, id, row, item) === 1
    }
    for (const shop of def.shops) {
        let occupied = ledger.goods.filter(
            (item) => def.goods.find((row) => row.id === item.id)?.type === shop.id && live(item),
        ).length
        for (const good of def.goods) {
            if (occupied >= shop.maxcount) break
            if (good.type !== shop.id || !allowed(tables, entry, id, good)) continue
            const old = ledger.goods.find((row) => row.id === good.id)
            if (old) continue
            const item = { id: good.id, start_sell_day: day, is_sold: false }
            ledger.goods.push(item)
            occupied++
        }
    }
    // Daily reusable goods can return alongside stock added after yesterday's
    // purchases. Retain all history but publish/sell at most the table capacity.
    const selected = new Set()
    for (const shop of def.shops) {
        let remaining = shop.maxcount
        for (const item of ledger.goods) {
            const good = def.goods.find((row) => row.id === item.id)
            if (good?.type === shop.id && live(item) && remaining > 0) {
                selected.add(good.id)
                remaining--
            }
        }
    }
    displayedStock.set(ledger, selected)
    return ledger
}
export function growupShopSnapshot(tables, entry, id, activityId) {
    const ledger = prepareGrowupShop(tables, entry, id),
        def = definitions(tables, id),
        g = entry.growup
    if (!ledger) return { activity_id: activityId, datas: [], sub_type_datas: [] }
    return {
        activity_id: activityId,
        datas: def.shops.map((shop) => ({
            type: shop.id,
            max_good_num: shop.maxcount,
            data: ledger.goods
                .filter((item) => {
                    const good = def.goods.find((row) => row.id === item.id)
                    return good?.type === shop.id
                })
                .map((item) => {
                    const good = def.goods.find((row) => row.id === item.id),
                        state = displayedStockState(tables, entry, id, good, item)
                    return {
                        id: good.id,
                        start_sell_day: item.start_sell_day,
                        state,
                        is_sold: item.is_sold,
                        cost: growupShopPrice(tables, g, id, good),
                    }
                }),
        })),
        sub_type_datas: def.subtypes.map((row) => {
            const count = ledger.counts.find((item) => item.sub_type === row.id),
                limit = limits(tables, entry, id, row.id)
            return {
                sub_type: row.id,
                day_buy_max_times: limit.daily,
                total_buy_times: limit.total,
                cur_day_buy_times: count?.cur_day_buy_times ?? 0,
                cur_buy_times: count?.cur_buy_times ?? 0,
            }
        }),
    }
}
export function buyGrowupShop(c, catalog, request) {
    const { row, entry } = catalog.require(c.state, c.now, request.activity_id, [60]),
        system = catalog.growup,
        g = entry.growup,
        ledger = prepareGrowupShop(c.tables, entry, row.systemId)
    ensure(ledger, 'Cultivation shop run is unavailable', ErrorCode.ActivityGrowUpInvalidStage)
    const saved = c.requestKey && ledger.replies[c.requestKey]
    if (saved !== undefined) {
        ensure(saved === request.good_id, 'Cultivation shop request identity changed', ErrorCode.InvalidArgument)
        catalog.notifyOne(c, row, true)
        return {}
    }
    ensure(
        (!row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId)) &&
            g.cur_stage >= 1 &&
            g.cur_stage <= 3 &&
            g.cur_growup_trail_stage !== g.cur_stage &&
            !g.rest_interact_pending_id &&
            !g.cur_event_data?.event_id &&
            g.cur_cost_expedition_count > 0 &&
            c.state.world.map_id === system.config(row.systemId).sceneID,
        'Cultivation shop is unavailable in current phase',
        ErrorCode.ActivityGrowUpInvalidStage,
    )
    const def = definitions(c.tables, row.systemId),
        good = def.goods.find((item) => item.id === request.good_id),
        item = ledger.goods.find((item) => item.id === request.good_id)
    ensure(
        good && allowed(c.tables, entry, row.systemId, good),
        'Cultivation shop benefit is unavailable; no payment taken',
        ErrorCode.FunctionClosed,
    )
    ensure(
        item && displayedStockState(c.tables, entry, row.systemId, good, item) === 1,
        'Cultivation shop good is not on sale',
        ErrorCode.ActivityGrowUpInvalidParam,
    )
    const limit = limits(c.tables, entry, row.systemId, good.goodstype)
    let count = ledger.counts.find((row) => row.sub_type === good.goodstype)
    if (!count) ledger.counts.push((count = { sub_type: good.goodstype, cur_day_buy_times: 0, cur_buy_times: 0 }))
    ensure(
        !limit.daily || count.cur_day_buy_times < limit.daily,
        'Cultivation daily shop limit reached',
        ErrorCode.ActivityGrowUpShopBuyTimesMax,
    )
    ensure(
        !limit.total || count.cur_buy_times < limit.total,
        'Cultivation shop total purchase limit reached',
        ErrorCode.ActivityGrowUpShopBuyTotalTimesMax,
    )
    const price = growupShopPrice(c.tables, g, row.systemId, good),
        shop = def.shops.find((s) => s.id === good.type),
        wallet = growupFinanceState(system, g, row.systemId)
    ensure(wallet.cur_money >= price, 'Insufficient cultivation shop money', ErrorCode.ActivityGrowUpShopCostError)
    spendGrowupMoney(system, g, row.systemId, price, 3, good.goodstype)
    if (shop.iscredit && good.debt) addGrowupShopDebt(system, g, row.systemId, good)
    const before = new Map(g.growup_train_attr.map((attr) => [attr.attr_id, attr.attr_value]))
    const benefits = growupShopBenefit(c.tables, good)
    applyGrowupShopBenefits(system, entry, row.systemId, benefits, c.randomInt)
    item.is_sold = true
    item.sold_day = g.cur_growup_stage
    count.cur_day_buy_times++
    count.cur_buy_times++
    if (c.requestKey) boundedSet(ledger.replies, c.requestKey, good.id, 64)
    const changes = g.growup_train_attr
        .map((attr) => ({ attr_id: attr.attr_id, attr_value: attr.attr_value - before.get(attr.attr_id) }))
        .filter((attr) => attr.attr_value)
    if (changes.length)
        // RuntimeData keeps the shop and travel change lists in separate caches.
        c.push('CSProtoActivityGrowUpAttrChangeSync', {
            activity_id: row.id,
            change_type: 4,
            growup_attr_change: changes,
        })
    if (benefits.some((command) => command.kind === 'train-experience'))
        c.pushBefore('CSProtoSyncGrowUpTrainOptionData', { data: g.train_options })
    catalog.notifyOne(c, row, true)
    return {}
}
export function publishGrowupShop(c, catalog, force = false, rows = catalog.rows) {
    for (const row of rows) {
        if (row.type !== 60 || !hasGrowupShop(catalog.tables, row.systemId)) continue
        const entry = c.state.activities?.[row.id]
        if (!entry) continue
        catalog.growup.ensure(entry, row.systemId)
        const payload = growupShopSnapshot(catalog.tables, entry, row.systemId, row.id),
            signature = JSON.stringify(payload)
        if (force || entry.growupShopSyncSignature !== signature) {
            c.pushBefore('CSProtoSyncGrowupShopData', payload)
            entry.growupShopSyncSignature = signature
        }
    }
}
