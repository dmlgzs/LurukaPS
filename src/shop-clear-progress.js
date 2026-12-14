import policy from '../configs/shop-clear-policy.json' with { type: 'json' }
import { ShopCatalog, refreshWindow, configTime } from './shops.js'
import { parseRewards } from './rewards.js'
import { ensure, GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const specialStock = new Set([34, 37, 39, 40, 41]) // Current IsHaveNotGainSpecialItem0601c9d5.
const models = new WeakMap(),
    warnings = new Set()
ensure(
    policy.version === 1 &&
        policy.condition === 15018 &&
        policy.predicateName === 'ShopClear' &&
        policy.sourceModel === 'fixed-unconditional-finite-purchase-quota' &&
        policy.periodicSource === 'current-goods-reset-window' &&
        policy.permanentSource === 'all-time-purchase-count' &&
        policy.legacyHistory === 'do-not-infer-earlier-reset-windows',
    'Shop-clear source policy is unavailable',
    ErrorCode.GameConfig,
)
function warn(key, reason) {
    const id = `${key}:${reason}`
    if (warnings.has(id)) return
    warnings.add(id)
    if (warnings.size > 256) warnings.delete(warnings.values().next().value)
    try {
        console.warn('[shop-clear]', JSON.stringify({ key, reason, action: 'skip-unproven-optional-source' }))
    } catch {
        /* Optional statistics cannot block ordinary awards. */
    }
}
function fixedShop(tables, id) {
    let cache = models.get(tables)
    if (!cache) models.set(tables, (cache = { catalog: new ShopCatalog(tables), shops: new Map() }))
    if (cache.shops.has(id)) return cache.shops.get(id)
    const reject = () => {
        cache.shops.set(id, null)
        warn(id, 'unsupported-fixed-stock-model')
        return null
    }
    const row = cache.catalog.shops.get(id)
    if (
        !row ||
        row.serverMallType !== 0 ||
        row.randomGoodsList ||
        row.goodsListPurchase ||
        row.unlockCondition ||
        row.timelimit ||
        row.endTime ||
        (row.launchType ?? 0) !== 0 ||
        row.duration !== -1
    )
        return reject()
    const ids = String(row.goodsList ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number),
        slots = []
    if (!ids.length || !ids.every(positive) || new Set(ids).size !== ids.length) return reject()
    const hours = tables.get('game').filter((r) => r.title === 'DAILY_REFRESH_TIME'),
        hour = Number(hours[0]?.value)
    if (hours.length !== 1 || !Number.isInteger(hour) || hour < 0 || hour >= 24) return reject()
    try {
        for (const slotId of ids) {
            const slot = cache.catalog.slots.get(slotId),
                goods = slot && cache.catalog.goods.get(slot.slotParam)
            if (
                slot?.slotType !== 1 ||
                !goods ||
                !positive(goods.goodsNum) ||
                ![1, 3, 4, 5].includes(goods.refreshType) ||
                goods.commonCondition ||
                goods.startTime ||
                goods.endTime ||
                goods.timelimit ||
                (goods.launchType ?? 0) !== 0 ||
                goods.autoOpen
            )
                return reject()
            const rewards = parseRewards(goods.item)
            if (!rewards.length || rewards.some((r) => specialStock.has(r.itemtype))) return reject()
            slots.push({
                slotId,
                goodsId: goods.goodsId,
                limit: goods.goodsNum,
                refreshType: goods.refreshType,
                refreshTypeParam: goods.refreshTypeParam,
            })
        }
        const result = { id, start: configTime(row.startTime), hour, slots }
        cache.shops.set(id, result)
        return result
    } catch (error) {
        if (!(error instanceof GameError)) throw error
        return reject()
    }
}
export { fixedShop as shopClearDefinition }
export function compileShopClearAlternative(tables, ast, param) {
    if (
        param !== 1 ||
        ast?.type !== 'or' ||
        tables.find('common_condition', policy.condition)?.name !== policy.predicateName
    )
        return null
    const shops = [],
        definitions = []
    let visited = 0
    const collect = (node, depth = 0) => {
        if (++visited > 64 || depth > 16) return false
        if (node?.type === 'or') return collect(node.left, depth + 1) && collect(node.right, depth + 1)
        const p = node?.tokens
        if (
            node?.type !== 'leaf' ||
            !Array.isArray(p) ||
            p.length !== 2 ||
            p[0] !== policy.condition ||
            !positive(p[1])
        )
            return false
        const definition = fixedShop(tables, p[1])
        if (!definition) return false
        shops.push(p[1])
        definitions.push(definition)
        return true
    }
    if (!collect(ast) || shops.length < 2 || shops.length > 32 || new Set(shops).size !== shops.length) return null
    return { shops, definitions }
}
function cleared(state, definition, now, schedule) {
    if (definition.start && now < definition.start) {
        schedule?.('shop-clear', definition.start)
        return 0
    }
    const root = state.shopPurchases
    if (root === undefined) return 0
    const key = `${state.player?.basic_info?.id ?? 0}:${definition.id}`
    if (!object(root)) {
        warn(key, 'invalid-quota-root')
        return null
    }
    let unknown = false
    for (const slot of definition.slots) {
        const record = root[`${definition.id}:${slot.slotId}`]
        if (record === undefined) return 0
        if (!object(record) || !uint(record.count)) {
            warn(key, 'invalid-purchase-count')
            unknown = true
            continue
        }
        if (slot.refreshType !== 1) {
            if (!uint(record.period)) {
                warn(key, 'invalid-purchase-period')
                unknown = true
                continue
            }
            try {
                const window = refreshWindow(slot, now, definition.hour)
                schedule?.('shop-clear', window.end)
                if (record.period !== window.start) return 0
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                warn(key, 'unavailable-refresh-window')
                unknown = true
                continue
            }
        }
        if (record.count < slot.limit) return 0
    }
    return unknown ? null : 1
}
export function shopClearAlternativeValue(state, rule, now, facts = new Map(), schedule) {
    if (!positive(now)) {
        warn(state.player?.basic_info?.id ?? 0, 'unavailable-observation-time')
        return null
    }
    let unknown = false
    for (const definition of rule.definitions) {
        const key = `shop-clear:${definition.id}`
        if (!facts.has(key)) facts.set(key, cleared(state, definition, now, schedule))
        const value = facts.get(key)
        if (value === 1) return 1
        if (value === null) unknown = true
    }
    return unknown ? null : 0
}
