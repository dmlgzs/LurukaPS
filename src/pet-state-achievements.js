import { petView, heroView } from './roster-draft.js'
import { captureTalentTier } from './capture-talent-progress.js'
import { effectiveFormationManager } from './formation-scope.js'
import { parsePetGuid } from './pet-guid.js'

const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff,
    warned = new Set()
function diagnose(reason, guid = '') {
    const key = reason + ':' + guid
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[pet-state-achievements] ' + JSON.stringify({ reason, guid, action: 'exclude-unproven-pet-state' }),
        )
    } catch {
        // Optional achievement evaluation must not block roster/training use.
    }
}
function highestTalent(tables, id) {
    const rows = tables
        .get('pet_talent')
        .map((row) => ({ id: row.id, range: String(row.grade).split('|').map(Number) }))
    if (
        !rows.length ||
        rows.some(
            (row) =>
                !positive(row.id) ||
                row.range.length !== 2 ||
                !row.range.every(Number.isSafeInteger) ||
                row.range[0] > row.range[1],
        )
    )
        return false
    const target = rows.find((row) => row.id === id)
    // Only the current top-tier shape is established. Lower named tiers would
    // need an exact-vs-at-least interpretation not supplied by these goals.
    return !!target && rows.every((row) => row.id === id || row.range[1] < target.range[0])
}
export function petStateAchievementRule(tables, tokens) {
    if (Array.isArray(tokens) && tokens[0] === 16021)
        return (
            tokens.length === 2 &&
            tokens.every(positive) &&
            tables.find('common_condition', 16021)?.name === 'KiboGeneNoUse'
        )
    if (!Array.isArray(tokens) || tokens.length !== 3 || !tokens.every(positive)) return false
    if (tokens[0] === 13093)
        return (
            tables.find('common_condition', 13093)?.name === 'PetFavorability' &&
            tables.get('pet_favorability').some((row) => row.level === tokens[1])
        )
    if (tokens[0] === 16020)
        return (
            tables.find('common_condition', 16020)?.name === 'KiboNoEvoLevel' &&
            tables.get('pet_level').some((row) => row.lv === tokens[1])
        )
    return (
        tokens[0] === 15041 &&
        tables.find('common_condition', 15041)?.name === 'TeamWithKiboTalentLevel' &&
        highestTalent(tables, tokens[1])
    )
}
// An accepted roster is sealed. One that needs a diagnostic is walked each time.
const rosters = new WeakMap()
export function permanentPets(tables, state, facts) {
    const key = 'owned-permanent-pets-for-state-achievements'
    if (facts.has(key)) return facts.get(key)
    const owner = state.player?.basic_info?.id,
        pets = new Map(),
        duplicates = new Set()
    if (!positive(owner) || !Array.isArray(petView(state))) {
        diagnose('missing-owned-pet-roster')
        facts.set(key, null)
        return null
    }
    const roster = petView(state),
        known = rosters.get(roster)
    if (known?.owner === owner && known.tables === tables) {
        facts.set(key, known.pets)
        return known.pets
    }
    let regular = Object.isFrozen(roster)
    for (const pet of roster) {
        if (pet?.type !== 1 || pet.trail || pet.trial || pet.is_trial || pet.abyss) continue
        try {
            const id = parsePetGuid(pet.guid)
            if (id.type !== 2 || id.ownerId !== owner || id.guid !== pet.guid || !tables.find('pet', pet.config_id))
                continue
            if (pets.has(id.guid) || duplicates.has(id.guid)) {
                pets.delete(id.guid)
                duplicates.add(id.guid)
                regular = false
                diagnose('duplicate-owned-pet', id.guid)
            } else pets.set(id.guid, pet)
        } catch {
            regular = false
            diagnose('invalid-owned-pet-identity', String(pet.guid))
        }
    }
    if (regular) rosters.set(roster, { owner, tables, pets })
    facts.set(key, pets)
    return pets
}
export function petStateAchievementValue(tables, state, tokens, facts = new Map()) {
    if (!petStateAchievementRule(tables, tokens)) return null
    const pets = permanentPets(tables, state, facts)
    if (!pets) return null
    if (tokens[0] === 16021) {
        const key = 'owned-pet-unused-mutation-maximum'
        if (!facts.has(key)) {
            let maximum = 0
            for (const pet of pets.values()) {
                // The current PetbaseInfo field is uint32; native/Lua defaults
                // an absent field to0. Do not sum pets or infer lifetime earnings.
                const value = pet.mutation_times === undefined ? 0 : pet.mutation_times
                if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
                    diagnose('invalid-unused-mutation-counter', pet.guid)
                    continue
                }
                maximum = Math.max(maximum, value)
            }
            facts.set(key, maximum)
        }
        return facts.get(key)
    }
    if (tokens[0] === 16020) {
        const history = state.petEvolutionHistory,
            levels = new Set(tables.get('pet_level').map((row) => row.lv))
        if (history !== undefined && (!history || typeof history !== 'object' || Array.isArray(history))) {
            diagnose('invalid-evolution-history-envelope')
            return null
        }
        return [...pets.values()].filter((pet) => {
            // Current permanent factories and catchSpecimen start rank1, and
            // accepted RankUpPet adds one ancestry step. It is not petStage.
            // Require the explicit zero-step counter, never default missing
            // legacy rank to1 or infer "never" from an empty history alone.
            if (pet.rank !== 1 || !levels.has(pet.lv) || pet.lv < tokens[1]) return false
            const records = history?.[pet.guid]
            if (records !== undefined && (!Array.isArray(records) || records.length > 0)) {
                diagnose('zero-step-counter-conflicts-with-evolution-history', pet.guid)
                return false
            }
            return true
        }).length
    }
    if (tokens[0] === 13093) {
        const levels = new Set(tables.get('pet_favorability').map((row) => row.level))
        let count = 0
        for (const { favor_lv } of pets.values())
            if (positive(favor_lv) && favor_lv >= tokens[1] && levels.has(favor_lv)) count++
        return count
    }
    const key = 'current-carried-pet-potential-tiers'
    if (!facts.has(key)) {
        const manager = effectiveFormationManager(state),
            group = manager?.groups?.find((row) => row.id === manager.cur_group),
            heroes = new Map(((state.player.heros_info && heroView(state)) ?? []).map((hero) => [hero.guid, hero])),
            carried = new Map(),
            counts = new Map()
        for (const slot of group?.heros ?? []) {
            const pet = pets.get(slot.pet_id),
                hero = heroes.get(slot.hero_id)
            if (
                !pet ||
                !hero ||
                ![0, 1].includes(hero.type ?? 0) ||
                hero.pet_id !== pet.guid ||
                pet.hero_id !== hero.guid ||
                carried.has(pet.guid)
            )
                continue
            try {
                // One fixed observation can contain several display targets.
                // Retain only scalar current tiers, never player references or
                // an archived capture snapshot across observations.
                const tier = captureTalentTier(tables, pet)
                carried.set(pet.guid, tier)
                counts.set(tier, (counts.get(tier) ?? 0) + 1)
            } catch {
                diagnose('invalid-carried-pet-potential', pet.guid)
            }
        }
        facts.set(key, counts)
    }
    return facts.get(key).get(tokens[1]) ?? 0
}
