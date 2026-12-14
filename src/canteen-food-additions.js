import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/canteen-food-count-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { readCanteenFoodLedger, canteenFoodScore } from './canteen-food-ledger.js'
import { cookingOutputCatalogue } from './cooking-output-catalogue.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const count = (v) => Number.isSafeInteger(v) && v >= 0
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const initial = Object.freeze({ version: 1, revision: 0, byItem: Object.freeze({}) })
const recipeSets = new WeakMap()
export const CanteenFoodCountScope = Object.freeze({
    all: 'all-legal-table-food',
    cooking: 'cooking-output-at-addition',
})
function recipeFoods(tables) {
    if (!recipeSets.has(tables)) {
        const source = cookingOutputCatalogue(tables)
        ensure(source.schema === 'recipe-groups', 'Current cooking output model is unsupported', ErrorCode.GameConfig)
        recipeSets.set(tables, new Set(source.outputGroups.keys()))
    }
    return recipeSets.get(tables)
}
export function canteenFoodAdditionFacts(state) {
    const value = state.home?.canteenFoodAdditions
    if (value === undefined) return initial
    ensure(
        object(value) && value.version === 1 && count(value.revision) && object(value.byItem),
        'Malformed canteen addition source',
        ErrorCode.GameConfig,
    )
    for (const [id, row] of Object.entries(value.byItem))
        ensure(
            /^[1-9]\d*$/.test(id) &&
                uint(Number(id)) &&
                object(row) &&
                count(row.added) &&
                row.added > 0 &&
                count(row.cookingAdded) &&
                row.cookingAdded <= row.added,
            'Malformed canteen per-item addition source',
            ErrorCode.GameConfig,
        )
    return value
}
export function canteenFoodAdditionRevision(state) {
    return canteenFoodAdditionFacts(state).revision
}
export function canteenFoodAdditionCount(state, scope) {
    ensure(
        Object.values(CanteenFoodCountScope).includes(scope),
        'Canteen food count scope is unselected',
        ErrorCode.FunctionClosed,
    )
    const field = scope === CanteenFoodCountScope.all ? 'added' : 'cookingAdded'
    let total = 0n
    for (const row of Object.values(canteenFoodAdditionFacts(state).byItem)) total += BigInt(row[field])
    // This projection is a wire achievement counter; the per-item saved facts
    // remain exact safe integers and are never rebuilt from current inventory.
    return Number(total > 0xffffffffn ? 0xffffffffn : total)
}
function chosenScope() {
    if (!policy.enabled || !policy.approved || policy.scope === 'pending') return null
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.producer === 'successful-6540-addition-itemnum' &&
            Object.values(CanteenFoodCountScope).includes(policy.scope),
        'Canteen achievement scope model is unsupported',
        ErrorCode.GameConfig,
    )
    return policy.scope
}
export function canteenFoodAdditionRule(tables, tokens) {
    return (
        chosenScope() !== null &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 15013 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 15013)?.name === 'KiboBoardFoodNum'
    )
}
export function canteenFoodAdditionValue(tables, state, tokens) {
    if (!canteenFoodAdditionRule(tables, tokens)) return null
    return Math.min(tokens[2], canteenFoodAdditionCount(state, chosenScope()))
}
// Only the original6540 operate_type1 success leaf calls this, after spend and
// the complete new canteen value have been written. The old canteen object is
// retained by the handler; validate its exact whole-item delta, not just stock.
export function recordCanteenFoodAddition(tables, state, build, before, items) {
    ensure(
        object(build) &&
            uint(build.guid) &&
            build.guid > 0 &&
            state.home?.builds?.includes(build) &&
            build.build_type === 6 &&
            build.locate &&
            [1, 4].includes(build.status) &&
            items instanceof Map &&
            items.size > 0 &&
            state.home.builds.filter((r) => r.guid === build.guid).length === 1,
        'Canteen addition has no unique placed source',
        ErrorCode.GameConfig,
    )
    const previousStock = readCanteenFoodLedger(tables, before),
        afterStock = readCanteenFoodLedger(tables, build.pet_canteen)
    for (const [id, quantity] of items) {
        ensure(
            uint(id) && id > 0 && uint(quantity) && quantity > 0,
            'Invalid successful canteen addition quantity',
            ErrorCode.GameConfig,
        )
        canteenFoodScore(tables, id)
    }
    for (const id of new Set([...previousStock.keys(), ...afterStock.keys(), ...items.keys()]))
        ensure(
            (afterStock.get(id) ?? 0) - (previousStock.get(id) ?? 0) === (items.get(id) ?? 0),
            'Successful canteen addition differs from the committed stock delta',
            ErrorCode.GameConfig,
        )
    const old = canteenFoodAdditionFacts(state),
        byItem = { ...old.byItem },
        cooked = recipeFoods(tables)
    for (const [id, quantity] of items) {
        const prior = byItem[id] ?? { added: 0, cookingAdded: 0 },
            added = prior.added + quantity,
            cookingAdded = prior.cookingAdded + (cooked.has(id) ? quantity : 0)
        ensure(count(added) && count(cookingAdded), 'Canteen addition history overflow', ErrorCode.GameConfig)
        byItem[id] = { added, cookingAdded }
    }
    const revision = old.revision + 1
    ensure(count(revision), 'Canteen addition source revision overflow', ErrorCode.GameConfig)
    markAchievementSource(state, 'canteen-food')
    state.home = { ...state.home, canteenFoodAdditions: { version: 1, revision, byItem } }
    return true
}
