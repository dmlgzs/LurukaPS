import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/manual-food-count-policy.json' with { type: 'json' }

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    warned = new Set()

function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[manual-food-progress] ' + JSON.stringify({ reason, action: 'preserve-optional-history' }))
    } catch {
        // An optional statistic must not reject successfully consumed food.
    }
}
function progress(state) {
    const saved = state.manualFoodProgress,
        playerId = state.player?.basic_info?.id
    if (
        !positive(playerId) ||
        (saved !== undefined &&
            (!object(saved) ||
                saved.version !== 1 ||
                saved.playerId !== playerId ||
                !object(saved.byItem) ||
                !Object.entries(saved.byItem).every(
                    ([id, row]) =>
                        /^[1-9]\d*$/.test(id) && positive(Number(id)) && object(row) && uint(row.hero) && uint(row.pet),
                )))
    ) {
        diagnose('unverifiable-manual-food-history')
        return null
    }
    return saved ?? { version: 1, playerId, byItem: {} }
}
function targets() {
    if (
        policy.version !== 1 ||
        !Array.isArray(policy.targets) ||
        !policy.targets.length ||
        policy.targets.length !== new Set(policy.targets).size ||
        !policy.targets.every((target) => target === 'hero' || target === 'pet')
    ) {
        diagnose('unsupported-manual-food-count-policy')
        return null
    }
    return policy.targets
}
function foodItem(tables, id) {
    const item = tables.find('common_item', id)
    return item?.type === 355 && item.useType === 8 && !!tables.find('food', id)
}
export function manualFoodRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(positive) &&
        tokens[0] === 15039 &&
        tables.find('common_condition', 15039)?.name === 'EatFoodByHand' &&
        foodItem(tables, tokens[1]) &&
        !!targets()
    )
}
export function manualFoodValue(tables, state, tokens) {
    if (!manualFoodRule(tables, tokens)) return null
    const saved = progress(state)
    if (!saved) return null
    const row = saved.byItem[tokens[1]]
    return Math.min(
        0xffffffff,
        targets().reduce((sum, target) => sum + (row?.[target] ?? 0), 0),
    )
}

// Call only after a validated manual6030 has consumed its portions and applied
// the supported effect. Inventory spending, canteens and worker meals are not
// producers. Keep target histories separate while the backend filter is LOCAL.
export function recordManualFoodUse(c, itemId, quantity, target) {
    if (!positive(itemId) || !positive(quantity) || !['hero', 'pet'].includes(target) || !foodItem(c.tables, itemId)) {
        diagnose('invalid-successful-manual-food-source')
        return false
    }
    const saved = progress(c.state)
    if (!saved) return false
    const old = saved.byItem[itemId] ?? { hero: 0, pet: 0 },
        value = Math.min(0xffffffff, old[target] + quantity)
    if (old[target] === value) return false
    markAchievementSource(c.state, 'manual-food')
    c.state.manualFoodProgress = {
        ...saved,
        byItem: { ...saved.byItem, [itemId]: { ...old, [target]: value } },
    }
    return true
}
