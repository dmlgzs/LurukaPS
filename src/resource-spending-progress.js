import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const maximum = 0xffffffffffffffffn
const selectors = new WeakMap()
export function resourceSpendingRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 4 || !tokens.every(uint)) return false
    const [kind, type, id, target] = tokens
    return (
        kind === 15012 &&
        id > 0 &&
        target > 0 &&
        tables.find('common_condition', kind)?.name === 'UseItem' &&
        ((type === 3 && !!tables.find('common_item', id)) ||
            (type === 10 && ![901, 902].includes(id) && !!tables.find('currency', id)))
    )
}
function tracked(tables) {
    if (!selectors.has(tables)) {
        const keys = new Set()
        for (const row of tables.get('journey_task_target')) {
            const tokens = String(row.condition).split('|').map(Number)
            if (row.targetParam === tokens.at(-1) && resourceSpendingRule(tables, tokens))
                keys.add(tokens[1] + ':' + tokens[2])
        }
        selectors.set(tables, keys)
    }
    return selectors.get(tables)
}
function progress(state) {
    const root = readDraftField(state, 'resourceSpendingProgress')
    if (root === undefined) return { version: 1, revision: 0, counts: {} }
    ensure(
        root &&
            typeof root === 'object' &&
            !Array.isArray(root) &&
            root.version === 1 &&
            Number.isSafeInteger(root.revision) &&
            root.revision >= 0 &&
            root.counts &&
            typeof root.counts === 'object' &&
            !Array.isArray(root.counts) &&
            Object.entries(root.counts).every(
                ([key, count]) =>
                    /^(3|10):[1-9]\d*$/.test(key) &&
                    uint(Number(key.split(':')[1])) &&
                    typeof count === 'string' &&
                    count.length <= 20 &&
                    /^(0|[1-9]\d*)$/.test(count) &&
                    BigInt(count) <= maximum,
            ),
        'Malformed committed resource spending progress',
        ErrorCode.GameConfig,
    )
    return root
}
export function resourceSpendingRevision(state) {
    return progress(state).revision
}
export function resourceSpendingValue(tables, state, tokens) {
    if (!resourceSpendingRule(tables, tokens)) return null
    const count = BigInt(progress(state).counts[tokens[1] + ':' + tokens[2]] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
export function recordResourceSpending(tables, state, type, id, amount) {
    const key = type + ':' + id
    if (!tracked(tables).has(key)) return false
    ensure(uint(amount) && amount > 0, 'Invalid successful resource spending amount', ErrorCode.GameConfig)
    const old = progress(state),
        before = BigInt(old.counts[key] ?? '0'),
        total = before + BigInt(amount),
        after = total > maximum ? maximum : total
    if (before === after) return false
    // Statistics cannot overflow a successful financial operation. No balance,
    // old period counter or refund receipt is imported as spending history.
    if (total > maximum || old.revision === Number.MAX_SAFE_INTEGER)
        try {
            console.warn('[resource-spending]', JSON.stringify({ reason: 'counter-saturated', resource: key }))
        } catch {
            // Diagnostic output must not invalidate an accepted payment.
        }
    state.resourceSpendingProgress = {
        version: 1,
        revision: Math.min(Number.MAX_SAFE_INTEGER, old.revision + 1),
        counts: { ...old.counts, [key]: String(after) },
    }
    return true
}
