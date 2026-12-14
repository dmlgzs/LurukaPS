import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const tracked = new WeakMap()

export function firstShopPurchaseRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 12013 &&
        positive(tokens[1]) &&
        tokens[2] === 1 &&
        tables.find('common_condition', 12013)?.name === 'ShopPurchase' &&
        tables.get('shop').some((row) => row.shopId === tokens[1])
    )
}

// A presence goal over an OR of current shops. Other compound models and
// quantity targets require their own source and count-vector contract.
export function compileFirstShopPurchase(tables, ast, param) {
    if (param !== 1 || ast?.type !== 'or' || tables.find('common_condition', 12013)?.name !== 'ShopPurchase')
        return null
    const shops = [],
        configured = new Set(tables.get('shop').map((row) => row.shopId))
    const collect = (node) => {
        if (node?.type === 'or') return collect(node.left) && collect(node.right)
        const tokens = node?.tokens
        if (
            node?.type !== 'leaf' ||
            !Array.isArray(tokens) ||
            tokens.length !== 3 ||
            tokens[0] !== 12013 ||
            !positive(tokens[1]) ||
            tokens[2] !== 1 ||
            !configured.has(tokens[1])
        )
            return false
        shops.push(tokens[1])
        return true
    }
    if (!collect(ast) || shops.length < 2 || shops.length > 32 || new Set(shops).size !== shops.length) return null
    return { shops }
}

function trackedShops(tables) {
    if (!tracked.has(tables)) {
        const ids = new Set()
        for (const row of tables.get('achievement')) {
            if (row.firstAchi !== row.id || (row.nextAchi_id ?? row.nextAchi ?? 0) !== 0) continue
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (firstShopPurchaseRule(tables, tokens)) ids.add(tokens[1])
        }
        tracked.set(tables, ids)
    }
    return tracked.get(tables)
}

function progress(state) {
    const root = state.firstShopPurchaseProgress
    if (root === undefined) return { version: 1, shops: [] }
    ensure(
        root &&
            !Array.isArray(root) &&
            root.version === 1 &&
            Array.isArray(root.shops) &&
            root.shops.every(positive) &&
            new Set(root.shops).size === root.shops.length,
        'Invalid successful first shop purchase progress',
        ErrorCode.GameConfig,
    )
    return root
}

export function firstShopPurchaseValue(state, rule) {
    const owned = new Set(progress(state).shops)
    return Number(rule.shops.some((id) => owned.has(id)))
}

export function recordFirstShopPurchase(tables, state, shop) {
    if (!trackedShops(tables).has(shop)) return false
    const old = progress(state)
    if (old.shops.includes(shop)) return false
    // This producer is called only after a successful ordinary-shop grant.
    // Inventory, GM grants and refresh-window quotas are not purchase facts.
    markAchievementSource(state, 'first-shop-purchase')
    state.firstShopPurchaseProgress = { version: 1, shops: [...old.shops, shop].sort((a, b) => a - b) }
    return true
}
