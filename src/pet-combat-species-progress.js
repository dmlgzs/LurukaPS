import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/pet-combat-species-policy.json' with { type: 'json' }
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { activeFormationManager, temporaryHeroes, temporaryPets } from './trial-actors.js'
import { isCanonicalPetGuid } from './pet-guid.js'
import { petModelEligibility } from './pet-model-eligibility.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff,
    warned = new Set()
const enabled = () =>
    policy.version === 1 &&
    policy.enabled === true &&
    policy.origin === 'LOCAL' &&
    policy.officiallyVerified === false &&
    policy.condition === 15047 &&
    policy.historyBackfill === false &&
    policy.source === 'accepted-new-player-hostile-hatred-edge' &&
    policy.identity === 'distinct-current-pet-config-id-at-entry' &&
    policy.party === 'effective-formation-with-reciprocal-hero-pet-bindings'
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[pet-combat-species] ' + JSON.stringify({ reason, action: 'keep-relations-skip-unproven-participation' }),
        )
    } catch {}
}
function progress(state) {
    const root = state.petCombatSpeciesProgress
    if (root === undefined) return { version: 1, revision: 0, species: [] }
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        !Number.isSafeInteger(root.revision) ||
        root.revision < 0 ||
        !Array.isArray(root.species) ||
        root.species.length > 100000 ||
        !root.species.every(positive) ||
        new Set(root.species).size !== root.species.length
    ) {
        diagnose('invalid-committed-species')
        return null
    }
    return root
}
export function petCombatSpeciesRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(positive) &&
        tokens[0] === 15047 &&
        tables.find('common_condition', 15047)?.name === 'FightWithPet'
    )
}
export function petCombatSpeciesValue(tables, state, tokens) {
    if (!petCombatSpeciesRule(tables, tokens)) return null
    return progress(state)?.species.length ?? null
}
function liveHostile(c, id) {
    const definition = enemyDefinition(c.tables, c.state, id),
        battle = c.state.combat
    if (!definition || definition.npc_duel || !(definition.max_hp > 0)) return false
    const pack = c.tables.find('enemy_pack', definition.pack_id)
    if (!pack || pack.specialCreateType === 1 || pack.ECampType === 2) return false
    const activation = battle.enemyActivations?.[combatEnemyRoot(id)],
        entity = battle.entities?.[id],
        terminal = battle.enemyTerminals?.[id]
    if (activation && (!activation.active || activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] !== pack.id))
        return false
    if (entity?.hp === 0 || (entity?.pack_id !== undefined && entity.pack_id !== pack.id)) return false
    if (terminal && activation?.generation === terminal.generation && terminal.pack_id === pack.id && terminal.hp === 0)
        return false
    return definition
}
function selectedRows(sources, wanted) {
    const map = new Map()
    for (const rows of sources)
        for (const row of rows) {
            if (!wanted.has(row.guid)) continue
            map.set(row.guid, map.has(row.guid) ? null : row)
        }
    return map
}
// Called only for newly accepted relation edges. Cached graphs, ordinary hurt,
// grants/equipment and repeated deltas do not establish a participation event.
export function newPlayerHostiles(c, { field, id, targets, players }) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel || c.state.combat?.map_id !== c.state.world.map_id) return []
    const candidates =
        field === 'players' && id === String(c.id) ? targets : field === 'objects' && players.includes(c.id) ? [id] : []
    const result = []
    for (const guid of candidates) {
        try {
            const enemy = liveHostile(c, guid)
            if (enemy) result.push({ guid, enemy })
        } catch {
            diagnose('current-party-or-enemy-unavailable')
        }
    }
    return result
}
export function recordPetCombatSpecies(c, hostiles) {
    if (!enabled() || !hostiles.length) return false
    try {
        const root = progress(c.state)
        if (!root || root.revision === Number.MAX_SAFE_INTEGER) return false
        const manager = activeFormationManager(c.state),
            group = manager?.groups?.find((row) => row.id === manager.cur_group)
        if (!group) return false
        const trials = temporaryPets(c.state),
            heroes = selectedRows(
                [c.state.player.heros_info.heros, temporaryHeroes(c.state)],
                new Set(group.heros.map((row) => row.hero_id)),
            ),
            pets = selectedRows([c.state.pets, trials], new Set(group.heros.map((row) => row.pet_id))),
            species = new Set(root.species)
        for (const slot of group.heros) {
            const hero = heroes.get(slot.hero_id),
                pet = pets.get(slot.pet_id)
            try {
                if (
                    !hero ||
                    !pet ||
                    hero.pet_id !== pet.guid ||
                    pet.hero_id !== hero.guid ||
                    !positive(pet.config_id) ||
                    (!trials.includes(pet) && !isCanonicalPetGuid(pet.guid, c.id)) ||
                    !petModelEligibility(c.tables, pet.config_id).eligible
                )
                    continue
                species.add(pet.config_id)
            } catch {
                diagnose('invalid-carried-pet')
            }
        }
        if (species.size === root.species.length) return false
        if (species.size > 100000) {
            diagnose('species-capacity-exhausted')
            return false
        }
        markAchievementSource(c.state, 'pet-combat-species')
        c.state.petCombatSpeciesProgress = {
            ...root,
            revision: root.revision + 1,
            species: [...species].sort((a, b) => a - b),
        }
        return true
    } catch {
        diagnose('current-party-or-enemy-unavailable')
        return false
    }
}
