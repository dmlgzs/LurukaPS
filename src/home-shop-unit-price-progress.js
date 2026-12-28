import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/home-shop-unit-price-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
ensure(
    policy.version === 1 &&
        policy.condition === 15024 &&
        policy.predicateName === 'HomeShopCost' &&
        positive(policy.currency) &&
        policy.source === 'successful-ordinary-shop-unit-payment' &&
        policy.comparison === 'strictly-greater-than-text-threshold' &&
        policy.legacyBackfill === false,
    'Home shop unit-price policy is unavailable',
    ErrorCode.GameConfig,
)
const warnings = new Set()
function warn(state, reason) {
    const key = `${state.player?.basic_info?.id ?? 0}:${reason}`
    if (warnings.has(key)) return
    warnings.add(key)
    if (warnings.size > 256) warnings.delete(warnings.values().next().value)
    try {
        console.warn('[home-shop-unit-price]', JSON.stringify({ reason, action: 'preserve-purchase-skip-statistic' }))
    } catch {
        /* An optional statistic must not prevent the normal purchase. */
    }
}
function read(state) {
    const saved = state.homeShopUnitPrice
    if (saved === undefined) return undefined
    if (
        !object(saved) ||
        saved.version !== 1 ||
        saved.currency_id !== policy.currency ||
        ![saved.maximum_unit_price, saved.shop_id, saved.goods_id, saved.slot_id, saved.purchased_at].every(positive)
    ) {
        warn(state, 'unverified-saved-source')
        return null
    }
    return saved
}
export function homeShopUnitPriceRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === policy.condition &&
        positive(tokens[1]) &&
        tables.find('common_condition', policy.condition)?.name === policy.predicateName &&
        !!tables.find('currency', policy.currency)
    )
}
export function homeShopUnitPriceValue(tables, state, tokens) {
    if (!homeShopUnitPriceRule(tables, tokens)) return null
    const saved = read(state)
    if (saved === null) return null
    // This is one qualifying purchase, not cumulative coins or a partial wallet balance.
    return (saved?.maximum_unit_price ?? 0) > tokens[1] ? tokens[1] : 0
}
export function recordHomeShopUnitPrice(state, shop, plans, now) {
    const old = read(state)
    if (old === null) return false
    if (shop.serverMallType !== 0 || !positive(shop.shopId) || !positive(now)) return false
    let best = old
    for (const { item } of plans) {
        const costs = item.pricing.costs
        if (!costs.some((r) => r.itemtype === 10 && r.itemid === policy.currency && r.itemnum > 0)) continue
        if (costs.length !== 1) {
            warn(state, 'unproven-mixed-currency-quote')
            continue
        }
        const price = costs[0].itemnum,
            slot = Number(item.key.split(':')[1])
        if (![price, slot, item.goods.goodsId].every(positive)) {
            warn(state, 'unverified-unit-quote')
            continue
        }
        if (price <= (best?.maximum_unit_price ?? 0)) continue
        best = {
            version: 1,
            maximum_unit_price: price,
            currency_id: policy.currency,
            shop_id: shop.shopId,
            slot_id: slot,
            goods_id: item.goods.goodsId,
            purchased_at: now,
        }
    }
    if (best === old) return false
    markAchievementSource(state, 'home-shop-unit-price')
    state.homeShopUnitPrice = best
    return true
}
