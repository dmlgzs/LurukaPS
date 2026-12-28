import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const selectors = new WeakMap()

export function shopPurchaseRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 6 || !tokens.every(uint)) return false
    const [kind, shop, type, specificItem, extraSelector, target] = tokens
    // Current12061 only declares a one-purchase presence goal with zero extra
    // selectors. Do not invent nonzero filters or a multi-purchase formula.
    return (
        kind === 12061 &&
        shop > 0 &&
        type > 0 &&
        specificItem === 0 &&
        extraSelector === 0 &&
        target === 1 &&
        tables.find('common_condition', kind)?.name === 'ShopPurchaseCommonItem' &&
        tables.get('shop').some((row) => row.shopId === shop)
    )
}
function trackedSelectors(tables) {
    if (!selectors.has(tables)) {
        const keys = new Set()
        for (const row of tables.get('journey_task_target')) {
            const tokens = String(row.condition).split('|').map(Number)
            if (row.targetParam === 1 && shopPurchaseRule(tables, tokens)) keys.add(tokens[1] + ':' + tokens[2])
        }
        selectors.set(tables, keys)
    }
    return selectors.get(tables)
}
function progress(state) {
    const root = state.shopPurchaseProgress
    if (root === undefined) return { version: 1, revision: 0, keys: [] }
    valid(
        root &&
            !Array.isArray(root) &&
            root.version === 1 &&
            uint(root.revision) &&
            Array.isArray(root.keys) &&
            root.keys.every(
                (key) =>
                    typeof key === 'string' &&
                    /^[1-9]\d*:[1-9]\d*$/.test(key) &&
                    key.split(':').map(Number).every(uint),
            ) &&
            new Set(root.keys).size === root.keys.length,
        'Invalid committed shop purchase progress',
    )
    return root
}
export function shopPurchaseRevision(state) {
    return progress(state).revision
}
export function shopPurchaseValue(tables, state, tokens) {
    if (!shopPurchaseRule(tables, tokens)) return null
    return Number(progress(state).keys.includes(tokens[1] + ':' + tokens[2]))
}
export function recordShopPurchase(tables, state, shop, rewards) {
    const tracked = trackedSelectors(tables),
        keys = [...new Set(rewards.filter((row) => row.itemnum > 0).map((row) => shop + ':' + row.itemtype))].filter(
            (key) => tracked.has(key),
        )
    if (!keys.length) return false
    const old = progress(state),
        added = keys.filter((key) => !old.keys.includes(key))
    if (!added.length) return false
    valid(old.revision < 0xffffffff, 'Committed shop purchase revision overflow')
    // Only the successful purchase transaction calls this producer. Inventory,
    // GM grants and refresh-limited shopPurchases cannot backfill this fact.
    state.shopPurchaseProgress = { version: 1, revision: old.revision + 1, keys: [...old.keys, ...added].sort() }
    return true
}
