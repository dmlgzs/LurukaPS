import { petView } from './roster-draft.js'
import policy from '../configs/manual-pet-food-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure, syncPlayer } from './handlers/common.js'
import { spend } from './inventory.js'
import { mountCandidates } from './mounts.js'
import { requirePetModel } from './pet-model-eligibility.js'
import { creditManualPetSatiety } from './production-work.js'
import { recordManualFoodUse } from './manual-food-progress.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function argument(value) {
    ensure(
        typeof value !== 'number' || Number.isSafeInteger(value),
        'Unsafe food target argument',
        ErrorCode.UseItemArgFail,
    )
    const text = String(value)
    ensure(
        /^(0|[1-9]\d*)$/.test(text) && BigInt(text) <= 0xffffffffffffffffn,
        'Invalid food target argument',
        ErrorCode.UseItemArgFail,
    )
    return BigInt(text).toString()
}
export function useManualPetFood(c, request) {
    const variants = {
        mode: 'current-wheel-satiety-only',
        quantity: 'ceil-visible-deficit-per-whole-food',
        capacity: 'home-profile-or-wire-uint32-bound',
        workBalance: 'preserve-exact-fraction-and-cut-at-current-time',
        additionalPetEffects: 'unimplemented',
        heroFoodEffects: 'unimplemented',
    }
    ensure(
        policy &&
            typeof policy === 'object' &&
            !Array.isArray(policy) &&
            policy.version === 1 &&
            typeof policy.enabled === 'boolean' &&
            typeof policy.approved === 'boolean' &&
            Object.keys(variants).every((key) => typeof policy[key] === 'string'),
        'Manual food policy is malformed',
        ErrorCode.GameConfig,
    )
    ensure(policy.enabled && policy.approved, 'Manual food policy is disabled', ErrorCode.FunctionClosed)
    ensure(
        Object.entries(variants).every(([key, value]) => policy[key] === value),
        'Manual food policy model is not implemented',
        ErrorCode.FunctionClosed,
    )
    ensure(
        uint(request.num) && request.num > 0,
        'Food use requires a positive whole quantity',
        ErrorCode.UseItemSendNumZero,
    )
    const item = c.tables.find('common_item', request.itemid)
    ensure(item, 'Food item does not exist', ErrorCode.ItemCannotFound)
    ensure(item.type === 355 && item.useType === 8, 'Item is not a manual food', ErrorCode.ItemIsNotFood)
    const food = c.tables.find('food', item.id)
    ensure(food, 'Food configuration does not exist', ErrorCode.FoodConfNotExist)
    ensure(uint(food.satietyScore), 'Invalid food satiety configuration', ErrorCode.GameConfig)
    ensure(food.satietyScore > 0, 'Food does not restore pet satiety', ErrorCode.FoodIsNotPetUse)
    ensure(
        Array.isArray(request.args) && request.args.length === 2,
        'Food requires an explicit target pair',
        ErrorCode.UseItemArgFail,
    )
    const target = argument(request.args[0]),
        id = argument(request.args[1])
    ensure(target === '0' || target === '1', 'Unknown food target type', ErrorCode.UseItemArgFail)
    if (target === '0') {
        ensure(id === '0', 'Invalid hero food target', ErrorCode.UseItemArgFail)
        ensure(false, 'Hero food effects are not implemented', ErrorCode.FunctionClosed)
    }
    ensure(id !== '0', 'Food pet target is missing', ErrorCode.UseItemArgFail)
    const pet = petView(c.state).find((row) => String(row.guid) === id)
    ensure(pet, 'Food pet is not owned', ErrorCode.PetNotExist)
    ensure(
        !pet.trail &&
            !pet.trial &&
            !pet.is_trial &&
            !pet.abyss &&
            pet.type !== 2 &&
            mountCandidates(c.tables, c.state).some((row) => String(row.guid) === id),
        'Food target is not a permanent pet on the current Kibo wheel',
        ErrorCode.UseItemArgFail,
    )
    requirePetModel(c.tables, pet)
    const profile = c.tables.find('pet_home_talent', pet.config_id),
        cap = profile ? profile.satietyScore : 0xffffffff
    ensure(uint(cap) && cap > 0, 'Invalid pet food capacity', ErrorCode.GameConfig)
    ensure(uint(pet.satiety_val), 'Invalid pet satiety', ErrorCode.PetSatietyInvalid)
    ensure(pet.satiety_val < cap, 'Pet satiety is full', ErrorCode.PetSatietyIsFull)
    const maximum = Math.ceil((cap - pet.satiety_val) / food.satietyScore)
    ensure(request.num <= maximum, 'Too many whole food portions for the current deficit', ErrorCode.UseItemArgFail)
    const gain = food.satietyScore * request.num,
        revision = c.state.petRevision ?? 0
    ensure(
        Number.isSafeInteger(gain) &&
            gain > 0 &&
            Number.isSafeInteger(revision) &&
            revision >= 0 &&
            revision < Number.MAX_SAFE_INTEGER,
        'Food recovery or revision overflow',
        ErrorCode.GameConfig,
    )
    // Game settles managed work at this request's time before the handler.
    // Never add to the wire floor and discard an already-paid fraction.
    spend(c.state, new Map([[item.id, request.num]]), 0, c.now)
    creditManualPetSatiety(c.state, id, gain, cap)
    c.state.petRevision = revision + 1
    c.reconcileProductionWork?.()
    recordManualFoodUse(c, item.id, request.num, 'pet')
    // The shared dispatcher publishes the final pet revision before the ACK.
    syncPlayer({ ...c, push: c.pushBefore })
    return { rewards: [] }
}
