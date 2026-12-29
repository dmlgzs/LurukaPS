import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { isTemporaryPet } from './pet-guid.js'

const curves = new WeakMap()

// Both lookups use the current link power and the same lvDif index.
// Do not conflate the source level or the two sets of columns.
function decayRate(tables, state, pet, level, columns) {
    ensure(Number.isSafeInteger(level) && level >= 0, 'Invalid pet decay level', ErrorCode.GameConfig)
    if (!level) return 0
    const balance =
        readDraftField(state.player, 'attr_infos')?.attrs?.find((row) => row.attr_id === 22)?.attr_val ?? '0'
    ensure(/^\d+$/.test(String(balance)), 'Invalid link power for pet ability', ErrorCode.GameConfig)
    const force = BigInt(balance)
    if (force >= BigInt(level)) return 0
    const rows = tables.get('pet_level_decay')
    let byDifference = curves.get(rows)
    if (!byDifference) {
        byDifference = new Map(rows.map((row) => [row.lvDif, row]))
        ensure(byDifference.size === rows.length, 'Duplicate pet level decay difference', ErrorCode.GameConfig)
        curves.set(rows, byDifference)
    }
    const row = byDifference.get(level - Number(force))
    if (!row) return 0
    const key = columns[pet.original_type === 1 ? 1 : pet.original_type === 2 ? 2 : 0]
    const amount = row[key]
    ensure(
        Number.isSafeInteger(amount) && amount >= 0 && amount <= 10000,
        'Invalid pet decay rate: ' + key,
        ErrorCode.GameConfig,
    )
    return amount
}

const attributes = ['normalAttriDown', 'bossAttriDown', 'eliteAttriDown']
const failure = ['normalSkillFail', 'bossSkillFail', 'eliteSkillFail']

// PetData.GetPetAbilityAllAttriDecay (0601c5a4) and petItem.lua use lv.
export function petAbilityDecay(tables, state, pet) {
    return decayRate(tables, state, pet, pet.lv ?? 0, attributes)
}

// LOCAL: retain the captured level for the Q skill. No positive-rate
// official 11151 sample yet distinguishes this from the current level.
export function skillFailureRate(tables, state, pet) {
    return decayRate(tables, state, pet, pet.suppress_lv ?? 0, failure)
}

export function requirePetFeedable(tables, state, pet) {
    ensure(!isTemporaryPet(pet), 'Temporary pet cannot be fed', ErrorCode.InvalidArgument)
    ensure(petAbilityDecay(tables, state, pet) === 0, 'Suppressed pet cannot be fed', ErrorCode.PetNotReachSuppressLv)
}
