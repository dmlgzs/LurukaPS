import { ensure } from './handlers/common.js'
import { petView } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { isCanonicalPetGuid, petGuidOwner } from './pet-guid.js'
import { completeExplorationMissions } from './exploration-progress.js'

const catalogs = new WeakMap()
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    ensure(
        tables.find('common_condition', 12040)?.name === 'HavePet',
        'Pet exploration condition changed',
        ErrorCode.GameConfig,
    )
    const rules = []
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('12040|')) continue
        const parts = row.condition.split('|').map(Number)
        ensure(
            parts.length === 4 &&
                parts.every(Number.isSafeInteger) &&
                parts[1] === 0 &&
                parts[2] > 0 &&
                parts[3] === 1 &&
                tables.find('pet', parts[2]) &&
                String(row.kibo) === String(parts[2]),
            'Invalid current owned-pet exploration rule',
            ErrorCode.GameConfig,
        )
        rules.push({ id: row.id, petId: parts[2], count: parts[3] })
    }
    catalogs.set(tables, rules)
    return rules
}

export function currentPetExplorationMissions(tables) {
    return catalog(tables)
}

export function observePetExploration(tables, state, now) {
    const owner = petGuidOwner(state),
        rules = catalog(tables),
        owned = new Set()
    const pets = petView(state)
    ensure(Array.isArray(pets), 'Owned pet exploration roster is unavailable', ErrorCode.GameConfig)
    for (const pet of pets) {
        if (pet.type !== 1 || pet.trail || pet.trial || pet.is_trial || pet.abyss) continue
        if (!isCanonicalPetGuid(pet.guid, owner)) continue
        owned.add(pet.config_id)
    }
    return completeExplorationMissions(
        tables,
        state,
        now,
        rules.filter((r) => owned.has(r.petId)).map((r) => ({ id: r.id, num: r.count })),
    )
}
