import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/home-max-price-sale-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
ensure(
    policy.version === 1 &&
        policy.condition === 15023 &&
        policy.predicateName === 'HomeOrderMaxValue' &&
        policy.qualifier === 'quoted-change-equals-configured-positive-upper' &&
        policy.creditOn === 'successful-shipment-settlement' &&
        policy.legacyBackfill === false,
    'Maximum-price sale policy is unavailable',
    ErrorCode.GameConfig,
)
const warnings = new Set()
function warn(state, reason) {
    const key = `${state.player?.basic_info?.id ?? 0}:${reason}`
    if (warnings.has(key)) return
    warnings.add(key)
    if (warnings.size > 256) warnings.delete(warnings.values().next().value)
    try {
        console.warn(
            '[home-max-price-sale]',
            JSON.stringify({ reason, action: 'preserve-sale-skip-unproven-statistic' }),
        )
    } catch {
        /* Optional statistics never prevent a normal inventory/payout result. */
    }
}
function quoteValid(q) {
    return (
        object(q) &&
        q.version === 1 &&
        [q.exchange_id, q.item_id, q.quantity, q.unit_price, q.quote_time, q.increase_percent, q.maximum_percent].every(
            positive,
        ) &&
        uint(q.day) &&
        q.increase_percent === q.maximum_percent
    )
}
function quoteMatches(entry) {
    const q = entry?.max_price_quote
    return (
        quoteValid(q) &&
        q.exchange_id === entry.id &&
        q.quantity <= entry.num &&
        q.unit_price === entry.unitPrice &&
        q.day === entry.day &&
        Array.isArray(entry.items) &&
        entry.items.length > 0 &&
        entry.items.every((r) => r.itemid === q.item_id && positive(r.itemnum)) &&
        entry.items.reduce((n, r) => n + r.itemnum, 0) === entry.num
    )
}
export function captureMaxPriceQuote(state, entry, change, maximum, quantity, now) {
    if (entry.max_price_quote !== undefined) {
        if (!quoteMatches(entry)) warn(state, 'unverified-existing-quote')
        return false
    }
    if (change !== maximum || !positive(maximum)) return false
    if (!state.homeExchange?.box?.includes(entry) || !positive(quantity) || quantity > entry.num) {
        warn(state, 'unverified-reservation')
        return false
    }
    const q = {
        version: 1,
        exchange_id: entry.id,
        item_id: entry.items?.[0]?.itemid,
        quantity,
        unit_price: entry.unitPrice,
        day: entry.day,
        quote_time: now,
        increase_percent: change,
        maximum_percent: maximum,
    }
    if (!quoteMatches({ ...entry, max_price_quote: q })) {
        warn(state, 'unverified-reservation-quote')
        return false
    }
    // Keep the first qualifying subset when equal-price reservations merge.
    // Current cancel restores/removes the entire item selection, not a subset.
    entry.max_price_quote = q
    return true
}
function read(state) {
    const saved = state.homeExchange?.maxPriceSale
    if (saved === undefined) return undefined
    if (
        !object(saved) ||
        saved.version !== 1 ||
        !quoteValid(saved.quote) ||
        !positive(saved.settled_at) ||
        saved.settled_at < saved.quote.quote_time ||
        !positive(saved.currency_id) ||
        !['manual', 'scheduled'].includes(saved.kind)
    ) {
        warn(state, 'unverified-counter-shape')
        return null
    }
    return saved
}
export function recordMaxPriceSale(state, entries, now, kind, currency, rewards) {
    const old = read(state)
    if (old !== undefined) return false
    if (
        !Array.isArray(entries) ||
        !positive(now) ||
        !['manual', 'scheduled'].includes(kind) ||
        !positive(currency) ||
        !Array.isArray(rewards) ||
        !rewards.some((r) => r.itemtype === 10 && r.itemid === currency && positive(r.itemnum))
    ) {
        warn(state, 'unverified-payout')
        return false
    }
    for (const entry of entries) {
        if (entry?.max_price_quote === undefined) continue // Unknown legacy/nonqualifying quotes are not backfilled.
        if (!quoteMatches(entry) || entry.max_price_quote.quote_time > now) {
            warn(state, 'unverified-settled-quote')
            continue
        }
        markAchievementSource(state, 'max-price-sale')
        state.homeExchange.maxPriceSale = {
            version: 1,
            quote: structuredClone(entry.max_price_quote),
            settled_at: now,
            kind,
            currency_id: currency,
        }
        return true
    }
    return false
}
export function maxPriceSaleRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === policy.condition &&
        tokens[1] === 0 &&
        tokens[2] === 1 &&
        tables.find('common_condition', policy.condition)?.name === policy.predicateName
    )
}
export function maxPriceSaleValue(tables, state, tokens) {
    if (!maxPriceSaleRule(tables, tokens)) return null
    const saved = read(state)
    return saved === null ? null : Number(!!saved)
}
