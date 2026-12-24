import { readDraftField } from './dirty-rows.js'
import { homeExchangeCurrency } from './home-exchange-currency.js'

const maximum = 0xffffffffffffffffn
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const warned = new Set()
function warn(state, reason) {
    const key = `${state.player?.basic_info?.id ?? 0}:${reason}`
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[home-sale-income] ' + JSON.stringify({ reason, action: 'preserve-sale-result-skip-unproven-statistic' }),
        )
    } catch {
        /* Optional statistics must not lose a normal sale payout. */
    }
}
function counter(state) {
    const saved = readDraftField(state, 'homeExchange')?.saleIncome
    if (saved === undefined) return { resourceId: null, total: 0n }
    if (
        !saved ||
        saved.version !== 1 ||
        saved.resourceType !== 10 ||
        !uint(saved.resourceId) ||
        !saved.resourceId ||
        typeof saved.total !== 'string' ||
        saved.total.length > 20 ||
        !/^(0|[1-9]\d*)$/.test(saved.total) ||
        BigInt(saved.total) > maximum
    ) {
        warn(state, 'unverified-counter-shape')
        return null
    }
    return { resourceId: saved.resourceId, total: BigInt(saved.total) }
}
// Only settleShipment calls this after its actual grantRewards result. Wallet,
// chart history, booking/cancel, order rewards and notice consumption are not
// sale-income producers. Unknown archives stay untouched without blocking cash.
export function recordHomeSaleIncome(state, currency, rewards) {
    if (!uint(currency) || !currency || !Array.isArray(rewards)) {
        warn(state, 'unverified-credit-source')
        return false
    }
    const rows = rewards.filter((r) => r?.itemtype === 10 && r.itemid === currency)
    if (!rows.every((r) => Number.isSafeInteger(r.itemnum) && r.itemnum > 0)) {
        warn(state, 'invalid-credit-amount')
        return false
    }
    const amount = rows.reduce((n, r) => n + BigInt(r.itemnum), 0n)
    if (!amount) return false
    const old = counter(state)
    if (!old) return false
    if (old.resourceId !== null && old.resourceId !== currency) {
        warn(state, 'currency-source-changed')
        return false
    }
    const sum = old.total + amount,
        total = sum > maximum ? maximum : sum
    if (sum > maximum) warn(state, 'counter-limit-saturated')
    if (total === old.total) return false
    state.homeExchange.saleIncome = { version: 1, resourceType: 10, resourceId: currency, total: String(total) }
    return true
}
export function homeSaleIncomeSignature(state) {
    const saved = counter(state)
    return saved ? `${saved.resourceId ?? 0}:${saved.total}` : 'unavailable'
}
export function homeSaleIncomeRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[0] === 16074 &&
        tokens[1] > 0 &&
        tables.find('common_condition', 16074)?.name === 'HomeBusinessCum'
    )
}
export function homeSaleIncomeValue(tables, state, tokens, facts = new Map()) {
    if (!homeSaleIncomeRule(tables, tokens)) return null
    const key = 'committed-home-sale-income'
    if (!facts.has(key)) {
        const saved = counter(state)
        if (!saved) facts.set(key, null)
        else if (saved.resourceId === null) facts.set(key, 0)
        else if (saved.resourceId !== homeExchangeCurrency(tables).resourceID) {
            warn(state, 'currency-source-changed')
            facts.set(key, null)
        } else facts.set(key, Number(saved.total > 0xffffffffn ? 0xffffffffn : saved.total))
    }
    return facts.get(key)
}
