import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const cache = new WeakMap()
export function petGeneSlots(tables) {
    let slots = cache.get(tables)
    if (slots) return slots
    const game = tables.get('game')
    const maximum = Number(game.find((row) => row.title === 'PET_DNA_MAX_NUM')?.value)
    const raw = game.find((row) => row.title === 'PET_DNAUNLOCK_NEW')?.value
    ensure(
        typeof raw === 'string' && Number.isSafeInteger(maximum) && maximum > 0,
        'Missing gene slot configuration',
        ErrorCode.GameConfig,
    )
    const unlock = new Map()
    for (const field of raw.split('|')) {
        const [pos, level, ...extra] = field.split('#').map(Number)
        ensure(
            !extra.length &&
                Number.isSafeInteger(pos) &&
                pos > 0 &&
                pos <= maximum &&
                Number.isSafeInteger(level) &&
                level >= 0 &&
                !unlock.has(pos),
            'Invalid gene slot configuration',
            ErrorCode.GameConfig,
        )
        unlock.set(pos, level)
    }
    ensure(unlock.size === maximum, 'Incomplete gene unlock configuration', ErrorCode.GameConfig)
    slots = { maximum, unlock, allOpen: [...unlock.values()].every((level) => level === 0) }
    cache.set(tables, slots)
    return slots
}

// Current 6517 reports every open slot, even on level-one pets with two
// genes. Keep the saved pair count and the actual list independent of this
// projection. No observed rule yet for a different, level-gated catalogue.
export function presentGeneSlots(tables, pet) {
    const saved = pet.gene_state
    if (pet.type === 2 || pet.trial || pet.trail || pet.is_trial || pet.abyss || !Array.isArray(pet.gene_infos))
        return saved
    const slots = petGeneSlots(tables)
    return slots.allOpen ? Math.max(saved ?? 0, slots.maximum) : saved
}
