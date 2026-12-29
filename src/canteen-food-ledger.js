import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0

// 6540 can arrive between two slices of old work. Keep the dishes in the
// visible inventory, but do not offer them to earlier simulated meals.
export function recordCanteenArrival(home, build, items, adding, now) {
    const automation = home.automation
    if (adding) {
        if (!automation?.farm?.behind || automation.farm.from >= now) return
    } else if (!automation?.foodArrivals?.length) return
    const arrivals = (automation.foodArrivals ?? []).map((row) => ({ ...row }))
    for (const [id, amount] of items) {
        if (adding) {
            const existing = arrivals.find((row) => row.build === build && row.id === id && row.at === now)
            if (existing) existing.count += amount
            else arrivals.push({ at: now, build, id, count: amount })
        } else {
            // A withdrawal first cancels the newest unconsumed deposits.
            let left = amount
            for (let i = arrivals.length - 1; i >= 0 && left; i--) {
                const row = arrivals[i]
                if (row.build !== build || row.id !== id) continue
                const take = Math.min(left, row.count)
                left -= take
                row.count -= take
            }
        }
    }
    const kept = arrivals.filter((row) => row.count > 0).sort((a, b) => a.at - b.at)
    home.automation = { ...automation }
    if (kept.length) home.automation.foodArrivals = kept
    else delete home.automation.foodArrivals
}

export function availableCanteenStock(state, build, id, count) {
    const pending = state.home?.automation?.foodArrivals
    if (!pending) return count
    for (const row of pending) if (row.build === build && row.id === id) count -= row.count
    ensure(uint(count), 'Canteen arrivals exceed stocked food', ErrorCode.GameConfig)
    return count
}

export function canteenFoodScore(tables, id, stored = false) {
    const item = tables.find('common_item', id)
    ensure(item, 'Food item configuration is missing', ErrorCode.GameConfig)
    ensure(item.type === 355, 'Item is not food', stored ? ErrorCode.GameConfig : ErrorCode.ItemIsNotFood)
    const food = tables.find('food', id)
    ensure(food, 'Food configuration is missing', ErrorCode.FoodConfNotExist)
    ensure(
        uint(food.satietyScore) && food.satietyScore <= 0x7fffffff,
        'Food satiety configuration is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        food.satietyScore > 0,
        'Food has no pet satiety use',
        stored ? ErrorCode.GameConfig : ErrorCode.FoodIsNotPetUse,
    )
    return food.satietyScore
}

// What the stocked whole dishes are worth in the current tables. The client
// shows this sum and never reads the saved total.
function stockedFood(tables, canteen, onDish) {
    ensure(
        canteen && typeof canteen === 'object' && !Array.isArray(canteen),
        'Invalid canteen state',
        ErrorCode.GameConfig,
    )
    ensure(Array.isArray(canteen.foods), 'Invalid stocked food list', ErrorCode.GameConfig)
    const foods = new Map()
    let value = 0n
    for (const entry of canteen.foods) {
        ensure(
            entry &&
                positive(entry.itemid) &&
                positive(entry.itemnum) &&
                (entry.itemtype === undefined || entry.itemtype === 3),
            'Invalid stocked food record',
            ErrorCode.GameConfig,
        )
        ensure(!foods.has(entry.itemid), 'Duplicate stocked food record', ErrorCode.GameConfig)
        const score = canteenFoodScore(tables, entry.itemid, true)
        value += BigInt(entry.itemnum) * BigInt(score)
        onDish?.(entry.itemid, entry.itemnum, score)
        ensure(value <= 0xffffffffn, 'Stocked food value overflow', ErrorCode.GameConfig)
        foods.set(entry.itemid, entry.itemnum)
    }
    return { foods, value }
}
// Optional visitor builds a local plan only. The ledger may still fail validation.
export function readCanteenFoodLedger(tables, canteen, onDish) {
    const { foods, value } = stockedFood(tables, canteen, onDish)
    // Whole-dish transfers must not rebuild unknown consumed/partial ledgers.
    const saved = canteen.food_value ?? 0
    ensure(
        uint(saved) && BigInt(saved) === value,
        'Stocked food value does not match whole dishes',
        ErrorCode.GameConfig,
    )
    return foods
}

// Dishes stocked under older tables keep the total of that time. Every meal
// and transfer then fails, and with them each request of the player. Only the
// total is derived anew, at login and before the time away is settled; a
// malformed list of dishes is left for the strict reader to report.
export function rebaseCanteenFoodValues(tables, state) {
    let changed = false
    for (const build of [...(state.home?.builds ?? []), ...(state.home?.storedBuilds ?? [])]) {
        const canteen = build.pet_canteen
        if (!canteen?.foods?.length) continue
        let value
        try {
            value = Number(stockedFood(tables, canteen).value)
        } catch {
            continue
        }
        const saved = canteen.food_value ?? 0
        if (saved === value || !uint(saved)) continue
        console.warn(
            '[canteen] ' + JSON.stringify({ event: 'food-value-rebased', build: build.guid, saved, current: value }),
        )
        build.pet_canteen = { ...canteen, food_value: value }
        changed = true
    }
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
