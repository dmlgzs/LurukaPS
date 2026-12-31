import { randomInt } from 'node:crypto'
import { readDraftField } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { recordActiveProgress } from './daily-active.js'
import { prepareBattlePassTaskPeriods } from './battle-pass-tasks.js'
import { homeCondition } from './home-grid.js'
import {
    ensureHomeExchange,
    exchangeClock,
    exchangeCatalogue,
    exchangeTutorialActive,
    prepareHomeExchange,
} from './home-exchange.js'
import { parseRewards, grantRewards } from './rewards.js'
import { spend } from './inventory.js'
import { rewardSource } from './reward-source.js'
import { recordHomeOrderCompletion } from './home-order-progress.js'
import { recordHomeGuidedOrder, homeGuidedConditionValue } from './home-guided-progress.js'
import exchangePolicy from '../configs/home-exchange-policy.json' with { type: 'json' }
const catalogues = new WeakMap()
export function exchangeOrderCatalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const orders = tables.get('home_exchange_order'),
        byId = new Map(orders.map((r) => [r.orderID, r]))
    ensure(
        orders.length && orders.length === byId.size,
        'Exchange order configuration unavailable',
        ErrorCode.HomeOrderConfInvalid,
    )
    const types = tables.get('home_exchange_order_type'),
        groups = new Map()
    for (const row of types) {
        ensure(
            Number.isInteger(row.orderTime) &&
                row.orderTime >= 1 &&
                row.orderTime <= 7 &&
                Number.isInteger(row.orderPeriod) &&
                row.orderPeriod > 0 &&
                row.orderPeriod % 86400 === 0 &&
                Number.isInteger(row.orderLevel) &&
                row.orderLevel > 0 &&
                Number.isInteger(row.orderNum) &&
                row.orderNum >= 0,
            'Invalid exchange order period or tier',
            ErrorCode.GameConfig,
        )
        let group = groups.get(row.orderTime)
        if (!group) groups.set(row.orderTime, (group = { weekday: row.orderTime, period: row.orderPeriod, tiers: [] }))
        ensure(
            group.period === row.orderPeriod && !group.tiers.some((r) => r.orderLevel === row.orderLevel),
            'Conflicting exchange order periods',
            ErrorCode.GameConfig,
        )
        group.tiers.push(row)
    }
    const game = (title) => tables.get('game').find((r) => r.title === title)?.value
    const refreshes = Number(game('ORDER_PERIOD_REFRESH_QUANTITY'))
    const legacyRefreshes = Number(game('ORDER_PERIOD_REFRESH'))
    const resetDays = String(game('ORDER_PERIOD_REFRESH_WEEK')).split('|').map(Number)
    const limit = Number(game('HOME_ORDER_LIMIT'))
    const policy = exchangePolicy.orderBoard
    ensure(
        policy.initialAndMigration === 'fill-to-limit' &&
            policy.rollover === 'retain-and-append-daily' &&
            policy.refresh === 'restore-on-configured-weekdays',
        'Unsupported order board policy',
        ErrorCode.GameConfig,
    )
    ensure(
        [refreshes, legacyRefreshes, limit].every((n) => Number.isInteger(n) && n > 0 && n <= 0xffffffff) &&
            resetDays.every((n) => Number.isInteger(n) && n >= 1 && n <= 7) &&
            limit <= orders.length,
        'Invalid order refresh allowance',
        ErrorCode.GameConfig,
    )
    for (const group of groups.values()) {
        group.tiers.sort((a, b) => a.orderLevel - b.orderLevel)
        group.levels = group.tiers.flatMap((t) => Array(Math.min(t.orderNum, limit)).fill(t.orderLevel))
        ensure(group.levels.length > 0, 'Empty daily order schedule', ErrorCode.HomeOrderConfInvalid)
    }
    const result = {
        orders,
        byId,
        groups: [...groups.values()],
        refreshes,
        legacyRefreshes,
        resetDays,
        limit,
        first: exchangeCatalogue(tables).first[1],
    }
    catalogues.set(tables, result)
    return result
}
export function exchangeOrderWindow(tables, now) {
    const { businessDay } = exchangeClock(tables, now),
        weekday = ((businessDay + 3) % 7) + 1
    const hour = exchangeCatalogue(tables).resetHour
    // orderTime is interpreted as ISO weekday. Current 1.0.0 has all seven
    // weekdays with one-day periods; explicit legacy sources keep their periods.
    const windows = exchangeOrderCatalogue(tables)
        .groups.map((group) => {
            const day = businessDay - ((weekday - group.weekday + 7) % 7),
                start = day * 86400 - 8 * 3600 + hour * 3600
            return { ...group, start, end: start + group.period }
        })
        .filter((w) => w.start <= now && now < w.end)
    ensure(windows.length === 1, 'Exchange order schedule is missing or ambiguous', ErrorCode.HomeOrderConfInvalid)
    return windows[0]
}
// The current 553 orders share four unlock expressions. Evaluate each once
// per selection, preserving the table order and never caching player state.
function orderFilter(state, exclude) {
    const decisions = new Map()
    return (row) => {
        if (exclude.has(row.orderID)) return false
        const key = row.orderUnlock
        if (!decisions.has(key)) decisions.set(key, exchangeOrderUnlocked(key, state))
        return decisions.get(key)
    }
}
export function orderCandidates(tables, state, level, exclude = new Set()) {
    const eligible = orderFilter(state, exclude)
    return exchangeOrderCatalogue(tables).orders.filter((row) => row.orderLevel === level && eligible(row))
}
export function exchangeOrderUnlocked(text, state, allowEarlierBand = false) {
    const match = /^2004#(\d+)\|2004#(\d+)$/.exec(String(text))
    if (!match) return homeCondition(text, state)
    ensure(
        exchangePolicy.orderUnlock === 'player-level-inclusive-range-for-paired-2004',
        'Unsupported exchange order unlock policy',
        ErrorCode.GameConfig,
    )
    const lower = Number(match[1]),
        upper = Number(match[2])
    ensure(
        Number.isSafeInteger(lower) && Number.isSafeInteger(upper) && lower > 0 && upper >= lower,
        'Invalid exchange order level bounds',
        ErrorCode.HomeOrderConfInvalid,
    )
    const level = state.player.basic_info.lv
    // A carried order can outlive the level band in which it was offered.
    // Do not guess a historical level or grant access to a higher band.
    return level >= lower && (level <= upper || allowEarlierBand)
}
function rememberOrderSequence(exchange, slots) {
    let next = exchange.nextOrderGuid === undefined ? 1 : exchange.nextOrderGuid
    ensure(
        Number.isSafeInteger(next) && next > 0 && next <= 0x100000000 && Array.isArray(slots),
        'Invalid exchange order identity counter',
        ErrorCode.GameConfig,
    )
    const ids = new Set()
    for (const slot of slots) {
        const guid = slot.guid === undefined ? 0 : slot.guid
        ensure(
            Number.isInteger(guid) && guid >= 0 && guid <= 0xffffffff && (!guid || !ids.has(guid)),
            'Invalid saved exchange order identity',
            ErrorCode.GameConfig,
        )
        if (guid) ids.add(guid)
        next = Math.max(next, guid + 1)
    }
    const receipts = exchange.orderReceipts ?? {}
    ensure(
        receipts && typeof receipts === 'object' && !Array.isArray(receipts),
        'Invalid exchange order receipt identities',
        ErrorCode.GameConfig,
    )
    for (const id of Object.keys(receipts)) {
        const guid = Number(id)
        ensure(
            Number.isInteger(guid) && guid > 0 && guid <= 0xffffffff && String(guid) === id,
            'Invalid exchange order receipt identity',
            ErrorCode.GameConfig,
        )
        next = Math.max(next, guid + 1)
    }
    // UInt32+1 is only a persisted exhausted sentinel, never a wire identity.
    exchange.nextOrderGuid = next
    return next
}
function needsTutorialOrder(tables, state, id) {
    return exchangeTutorialActive(tables, state) && !homeGuidedConditionValue([16089, id, 1], state)
}

export function capturedExchangeBoard(tables, state, at, base) {
    const config = exchangeOrderCatalogue(tables),
        window = exchangeOrderWindow(tables, at)
    const rows = base.order_guid ?? [],
        refreshes = base.refresh_times ?? 0
    if (
        base.start_time !== window.start ||
        base.end_time !== window.end ||
        !Number.isInteger(refreshes) ||
        refreshes < 0 ||
        refreshes > config.refreshes ||
        !Array.isArray(rows) ||
        rows.length > config.limit
    )
        return
    const seen = new Set(),
        slots = []
    for (const { guid, order_id } of rows) {
        const row = config.byId.get(order_id)
        if (!row || !Number.isInteger(guid) || guid <= 0 || guid >= 0xffffffff || seen.has(guid)) return
        seen.add(guid)
        const slot = { guid, order_id, level: row.orderLevel }
        if (order_id === config.first && needsTutorialOrder(tables, state, order_id)) slot.tutorial = true
        else {
            if (!exchangeOrderUnlocked(row.orderUnlock, state, true)) return
            slot.capturedBand = row.orderUnlock
        }
        slots.push(slot)
    }
    const exchange = {
        board: { start: window.start, end: window.end, offerVersion: 2, initialized: true, refreshes, slots },
        boardSourceVersion: exchangePolicy.resourceVersion,
    }
    rememberOrderSequence(exchange, slots)
    return exchange
}

function refreshBudget(config, window, old) {
    const boundary = window.start - Math.min(...config.resetDays.map((day) => (window.weekday - day + 7) % 7)) * 86400
    if (!old || old.start < boundary || old.start > window.start) return config.refreshes
    const allowance = old.offerVersion === 1 ? config.legacyRefreshes : config.refreshes
    ensure(
        Number.isInteger(old.refreshes) && old.refreshes >= 0 && old.refreshes <= allowance,
        'Invalid saved refresh allowance',
        ErrorCode.GameConfig,
    )
    return Math.max(0, config.refreshes - (allowance - old.refreshes))
}

function offer(exchange, row, level) {
    ensure(exchange.nextOrderGuid <= 0xffffffff, 'Exchange order identity exhausted', ErrorCode.GameConfig)
    return { level: row.orderLevel, guid: exchange.nextOrderGuid++, order_id: row.orderID, offeredLevel: level }
}

// Build pools once per refill. The board limit bounds the work even after
// years offline. Reuse the configured tier mix for the LOCAL initial fill.
function refill(c, config, window, slots, initial, days) {
    if (!days || slots.length >= config.limit) return
    const eligible = orderFilter(c.state, new Set(slots.map((s) => s.order_id)).add(config.first)),
        pools = new Map()
    for (const row of config.orders) {
        if (!eligible(row)) continue
        if (!pools.has(row.orderLevel)) pools.set(row.orderLevel, [])
        pools.get(row.orderLevel).push(row)
    }
    const rng = c.randomInt ?? randomInt,
        offeredLevel = c.state.player.basic_info.lv
    for (let i = days - 1; i >= 0 && slots.length < config.limit; i--) {
        const daily = initial || i === 0 ? window : exchangeOrderWindow(c.tables, window.start - i * 86400)
        const before = slots.length
        for (const tier of daily.levels) {
            if (slots.length >= config.limit) break
            const pool = pools.get(tier)
            if (!pool?.length) continue
            const index = rng(0, pool.length)
            slots.push(offer(c.state.homeExchange, pool[index], offeredLevel))
            pool[index] = pool.at(-1)
            pool.pop()
        }
        if (initial && slots.length === before) break
    }
}

function updateBoard(c, exchange) {
    const { tables, state, now } = c
    const config = exchangeOrderCatalogue(tables),
        window = exchangeOrderWindow(tables, now)
    const old = exchange.board
    const required = needsTutorialOrder(tables, state, config.first)
    if (
        old?.offerVersion === 2 &&
        old.start === window.start &&
        old.end === window.end &&
        old.initialized &&
        (!old.deferred || (old.slots.length >= config.limit && !old.slots.some((s) => s.done))) &&
        (!required || old.slots.some((s) => !s.done && s.order_id === config.first))
    )
        return old

    const previous = old?.slots ?? []
    rememberOrderSequence(exchange, old?.deferred ? [...previous, old.deferred] : previous)
    const compatible = old?.offerVersion === 1 || old?.offerVersion === 2
    if (old && !compatible) exchange.legacyBoard ??= structuredClone(old)
    const slots = compatible
        ? previous.filter((s) => s.guid && !s.done && config.byId.get(s.order_id)?.orderLevel === s.level)
        : []
    const board = {
        start: window.start,
        end: window.end,
        offerVersion: 2,
        refreshes: refreshBudget(config, window, compatible ? old : null),
        slots,
    }
    if (old?.deferred && config.byId.get(old.deferred.order_id)?.orderLevel === old.deferred.level) {
        if (slots.length < config.limit) slots.push(old.deferred)
        else board.deferred = old.deferred
    }
    // HOME_EXCHANGE_FIRST can require a specific order below its ordinary
    // level band. Make room without destroying an existing paid-for reroll.
    if (required) {
        const index = slots.findIndex((s) => s.order_id === config.first)
        const row = config.byId.get(config.first)
        ensure(row, 'Missing tutorial order', ErrorCode.HomeOrderConfInvalid)
        const slot = index >= 0 ? slots.splice(index, 1)[0] : offer(exchange, row, state.player.basic_info.lv)
        if (slots.length >= config.limit) board.deferred = slots.pop()
        slots.unshift({ ...slot, tutorial: true })
    }
    const initial = old?.offerVersion !== 2 || !old.initialized
    const days = initial
        ? config.limit
        : Math.min(config.limit, Math.max(0, Math.floor((window.start - old.start) / 86400)))
    refill(c, config, window, slots, initial, days)
    board.initialized = slots.length > 0 || !initial
    exchange.board = board
    exchange.boardSourceVersion ??= exchangePolicy.resourceVersion
    return board
}

export function ensureExchangeOrderBoard(c) {
    return updateBoard(c, ensureHomeExchange(c.tables, c.state, c.now, c.randomInt))
}

// 6228 carries the initial order board. A visible page can read its cached
// data without ever sending 6225. Publish only on actual changes.
export function prepareHomeTrading(c, options) {
    const key = readDraftField(c.state, 'homeExchange')?.marketChecked
    const changed = prepareHomeExchange(c, options)
    if (!changed && options?.publish !== false && key === readDraftField(c.state, 'homeExchange')?.marketChecked) return
    const exchange = c.state.homeExchange
    if (!exchange?.market || exchange.marketUnavailable) return
    const before = exchange.board
    const board = updateBoard(c, exchange)
    if (before !== board && board.initialized && options?.publish !== false)
        c.pushBefore('CSProtoSCHomeExchangeInfo', { order_board: exchangeOrderSnapshot(c.state) })
}
export function exchangeOrderSnapshot(state, rewards = []) {
    const board = state.homeExchange.board
    return {
        base: {
            start_time: board.start,
            end_time: board.end,
            refresh_times: board.refreshes,
            order_guid: board.slots
                .filter((s) => s.guid && !s.done)
                .map((s) => ({ guid: s.guid, order_id: s.order_id })),
        },
        rewards,
    }
}
export function refreshExchangeOrder(c, r) {
    ensure(Number.isInteger(r.order_guid) && r.order_guid > 0 && r.order_guid <= 0xffffffff, 'Invalid order identity')
    const board = ensureExchangeOrderBoard(c),
        slot = board.slots.find((s) => s.guid === r.order_guid && !s.done)
    ensure(slot, 'Exchange order was not found', ErrorCode.HomeOrderNotExists)
    ensure(
        !slot.tutorial || !needsTutorialOrder(c.tables, c.state, slot.order_id),
        'Required tutorial order cannot be refreshed',
        ErrorCode.HomeOrderCannotRefresh,
    )
    ensure(board.refreshes > 0, 'Exchange order refresh allowance exhausted', ErrorCode.ExchangeOrderNotRefershTime)
    const current = exchangeOrderCatalogue(c.tables).byId.get(slot.order_id)
    ensure(
        current?.orderLevel === slot.level,
        'Exchange order tier configuration changed',
        ErrorCode.HomeOrderConfInvalid,
    )
    const excluded = new Set([
            exchangeOrderCatalogue(c.tables).first,
            board.deferred?.order_id,
            ...board.slots.map((s) => s.order_id).filter(Boolean),
        ]),
        pool = orderCandidates(c.tables, c.state, slot.level, excluded)
    ensure(pool.length, 'No alternative unlocked order of this tier', ErrorCode.HomeOrderRefreshNoChange)
    slot.order_id = pool[(c.randomInt ?? randomInt)(0, pool.length)].orderID
    slot.offeredLevel = c.state.player.basic_info.lv
    delete slot.tutorial
    delete slot.capturedBand
    board.refreshes--
    return exchangeOrderSnapshot(c.state)
}
export function exchangeOrderPlan(tables, state, row, now, offeredLevel, tutorial = false, capturedBand) {
    ensure(row, 'Exchange order configuration unavailable', ErrorCode.HomeOrderConfigNotExists)
    const eligibility = offeredLevel === undefined ? state : { player: { basic_info: { lv: offeredLevel } } }
    ensure(
        offeredLevel === undefined || (Number.isInteger(offeredLevel) && offeredLevel > 0),
        'Invalid saved order offer level',
        ErrorCode.GameConfig,
    )
    ensure(
        (tutorial && row.orderID === exchangeOrderCatalogue(tables).first) ||
            exchangeOrderUnlocked(
                row.orderUnlock,
                eligibility,
                capturedBand !== undefined && capturedBand === row.orderUnlock,
            ),
        'Exchange order is locked',
        ErrorCode.HomeOrderNotOpen,
    )
    const costs = parseRewards(row.orderNeedMaterials),
        rewards = parseRewards(row.orderReward),
        reputation = parseRewards(row.orderReputation)
    ensure(
        costs.length && costs.every((r) => r.itemtype === 3),
        'Exchange order material type is not implemented',
        ErrorCode.FunctionClosed,
    )
    ensure(
        reputation.every((r) => r.itemtype === 29 && tables.find('groups', r.itemid)),
        'Invalid exchange order reputation configuration',
        ErrorCode.GameConfig,
    )
    const mallSetting = (title) => tables.get('mall_game').find((r) => r.title === title)?.value
    const card = state.monthlyCard,
        monthly = card?.end_time > now && card.purchase_sdk_id === Number(mallSetting('MONTHLY_CADR_PURCHASE_SDK_ID'))
    if (monthly) {
        const items = String(mallSetting('MONTHLY_CADR_HOME_BUFF_ITEM'))
                .split('|')
                .map((value) => value.split('#').map(Number)),
            rates = String(mallSetting('MONTHLY_CADR_HOME_BUFF_VALUE')).split('|').map(Number)
        ensure(
            items.length === rates.length &&
                items.every((pair) => pair.length === 2 && pair.every((n) => Number.isInteger(n) && n > 0)) &&
                rates.every((rate) => Number.isInteger(rate) && rate >= 0),
            'Monthly order benefit configuration unavailable',
            ErrorCode.GameConfig,
        )
        for (const reward of rewards) {
            const index = items.findIndex(([type, id]) => reward.itemtype === type && reward.itemid === id)
            if (index >= 0) reward.itemnum += Math.floor((reward.itemnum * rates[index]) / 10000)
        }
    }
    return { costs, rewards: [...rewards, ...reputation] }
}
export function submitExchangeOrder(c, r) {
    prepareBattlePassTaskPeriods(c.tables, c.state, c.now)
    ensure(
        Number.isInteger(r.order_guid) && r.order_guid > 0 && r.order_guid <= 0xffffffff,
        'Invalid exchange order identity',
    )
    const board = ensureExchangeOrderBoard(c),
        exchange = c.state.homeExchange
    if (exchange.orderReceipts?.[r.order_guid]) return exchangeOrderSnapshot(c.state)
    const slot = board.slots.find((s) => s.guid === r.order_guid && !s.done)
    ensure(slot, 'Exchange order was not found', ErrorCode.HomeOrderNotExists)
    const row = exchangeOrderCatalogue(c.tables).byId.get(slot.order_id)
    ensure(row?.orderLevel === slot.level, 'Exchange order tier configuration changed', ErrorCode.HomeOrderConfInvalid)
    const plan = exchangeOrderPlan(c.tables, c.state, row, c.now, slot.offeredLevel, slot.tutorial, slot.capturedBand)
    const costs = new Map()
    for (const cost of plan.costs) costs.set(cost.itemid, (costs.get(cost.itemid) ?? 0) + cost.itemnum)
    spend(c.state, costs, 0, c.now)
    const rewards = grantRewards(c.tables, c.state, plan.rewards)
    slot.done = true
    recordHomeGuidedOrder(c.tables, c.state, row.orderID)
    const receipts = (exchange.orderReceipts ??= {})
    receipts[r.order_guid] = { id: slot.order_id, time: c.now, level: row.orderLevel }
    const keys = Object.keys(receipts).sort((a, b) => Number(a) - Number(b))
    for (const key of keys.slice(0, Math.max(0, keys.length - 256))) delete receipts[key]
    recordHomeOrderCompletion(c.tables, c.state, row.orderLevel)
    recordActiveProgress(c.tables, c.state, 15003, 1, c.now)
    // 6227 replaces the cached order list until the next business day.
    // Restore the displaced offer on the first vacancy, without a new roll.
    if (board.deferred) updateBoard(c, exchange)
    c.pushBefore('CSProtoSyncPlayerData', {
        basic_info: c.state.player.basic_info,
        attr_infos: c.state.player.attr_infos,
        sbag_infos: c.state.player.sbag_infos,
    })
    return exchangeOrderSnapshot(c.state, [{ rewards, src: rewardSource(c.tables, 'exchangeOrderSubmit') }])
}
