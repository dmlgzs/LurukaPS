import policy from '../configs/starter-formation-policy.json' with { type: 'json' }
import { permanentPets } from './pet-state-achievements.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'
import { effectiveFormationManager } from './formation-scope.js'
import { GameError } from './handlers/common.js'

const models = new WeakMap(),
    positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const relation = tables.get('game').find((r) => r.title === 'ITEM_TYPE_441_PET_ITEM_RELATION'),
        pairs = String(relation?.value ?? '')
            .split('|')
            .map((s) => s.split('#').map(Number)),
        ranks = new Map(),
        familyEcho = new Map(),
        byPet = new Map()
    let valid =
        pairs.length === 3 &&
        pairs.every((r) => r.length === 2 && r.every(positive)) &&
        new Set(pairs.map((r) => r[0])).size === pairs.length &&
        new Set(pairs.map((r) => r[1])).size === pairs.length
    for (const row of tables.get('pet_rank')) {
        if (!positive(row.petId) || !positive(row.petGroup) || ranks.has(row.petId)) valid = false
        ranks.set(row.petId, row.petGroup)
    }
    for (const [echo, custom] of pairs) {
        const base = tables.find('pet_customized', custom)?.petId,
            pet = tables.find('pet', base),
            family = ranks.get(base)
        if (
            !positive(family) ||
            familyEcho.has(family) ||
            pet?.starsoulItem !== echo ||
            !tables.find('common_item', echo)
        )
            valid = false
        familyEcho.set(family, echo)
    }
    for (const [id, family] of ranks) {
        if (!familyEcho.has(family)) continue
        if (tables.find('pet', id)?.starsoulItem !== familyEcho.get(family)) valid = false
        byPet.set(id, family)
    }
    const value = valid ? { byPet, size: familyEcho.size } : null
    models.set(tables, value)
    if (!value)
        console.warn('[starter-formation] Current family references require review; condition stays unavailable')
    return value
}
export function starterFormationRule(tables, tokens, required = 3) {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.approved === true &&
        policy.officiallyVerified === false &&
        policy.scope === 'current-permanent-formation' &&
        policy.candidates === 'starter-echo-custom-reference-to-pet-rank-family' &&
        policy.count === 'one-per-evolution-family' &&
        Array.isArray(tokens) &&
        tokens.length === 1 &&
        tokens[0] === 15082 &&
        tables.find('common_condition', 15082)?.name === 'TeamWishSpecialKibo' &&
        model(tables)?.size === required
    )
}
export function starterFormationValue(tables, state, tokens, facts = new Map()) {
    if (!starterFormationRule(tables, tokens)) return null
    const key = 'current-starter-formation-families'
    if (facts.has(key)) return facts.get(key)
    if (state.combat?.npcDuel) return 0
    const manager = effectiveFormationManager(state),
        group = manager?.groups?.find((r) => r.id === manager.cur_group)
    if (!group || group.id === 0) return 0
    const pets = permanentPets(tables, state, facts)
    if (!pets) return null
    let records
    try {
        records = permanentHeroFavorRecords(tables, state)
    } catch (error) {
        if (!(error instanceof GameError)) throw error
        return null
    }
    const heroes = new Map(records.map(({ actor }) => [actor.guid, actor])),
        families = new Set()
    for (const slot of group.heros ?? []) {
        const hero = heroes.get(slot.hero_id),
            pet = pets.get(slot.pet_id)
        if (
            !hero ||
            !pet ||
            hero.pet_id !== pet.guid ||
            pet.hero_id !== hero.guid ||
            (hero.trial_pet && hero.trial_pet !== '0')
        )
            continue
        const family = model(tables).byPet.get(pet.config_id)
        if (family !== undefined) families.add(family)
    }
    facts.set(key, families.size)
    return families.size
}
