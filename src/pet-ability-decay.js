import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { isTemporaryPet } from './pet-guid.js'

const curves = new WeakMap()

// PetData.GetPetAbilityAllAttriDecay (0601c585) and petItem.lua both use
// current pet level and currency 22. The capture level is a separate field.
export function petAbilityDecay(tables, state, pet) {
    const level = pet.lv ?? 0
    ensure(Number.isSafeInteger(level) && level >= 0, 'Invalid current pet level', ErrorCode.GameConfig)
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
    const key =
        pet.original_type === 1 ? 'bossAttriDown' : pet.original_type === 2 ? 'eliteAttriDown' : 'normalAttriDown'
    const amount = row[key]
    ensure(
        Number.isSafeInteger(amount) && amount >= 0 && amount <= 10000,
        'Invalid pet attribute decay',
        ErrorCode.GameConfig,
    )
    return amount
}

export function requirePetFeedable(tables, state, pet) {
    ensure(!isTemporaryPet(pet), 'Temporary pet cannot be fed', ErrorCode.InvalidArgument)
    ensure(petAbilityDecay(tables, state, pet) === 0, 'Suppressed pet cannot be fed', ErrorCode.PetNotReachSuppressLv)
}
