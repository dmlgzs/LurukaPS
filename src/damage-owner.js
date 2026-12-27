import { petView } from './roster-draft.js'
import { temporaryHeroes, temporaryPets } from './trial-actors.js'
import { currentSummonRecord } from './current-summon-record.js'
// GUID bit layouts are not an ownership check: older pet saves can still use
// small GUIDs, and a summon may belong to either a player pet or an enemy.
function resolvePlayerDamageSource(state, source, owned) {
    let id = String(source ?? '0')
    const seen = new Set()
    while (id !== '0' && !seen.has(id) && seen.size < 16) {
        seen.add(id)
        if (owned(id)) return true
        const entity = state.combat?.entities?.[id]
        // Old saves may retain the owner link after the form has ended.
        if (entity?.transformed && state.world?.transform?.guid !== id) return false
        id = String(state.combat?.summons?.[id]?.owner_id ?? entity?.owner_id ?? '0')
    }
    return false
}
export function isPlayerDamageSource(state, source) {
    return resolvePlayerDamageSource(
        state,
        source,
        (id) =>
            state.player.heros_info.heros.some((hero) => String(hero.guid) === id) ||
            petView(state).some((pet) => String(pet.guid) === id) ||
            temporaryHeroes(state).some((hero) => String(hero.guid) === id) ||
            temporaryPets(state).some((pet) => String(pet.guid) === id),
    )
}
// A battle report cannot change the formation/owned roster during its hurt
// rows. Build membership only on first use, and discard it after this report;
// owner links still resolve against the current combat state on every call.
export function playerDamageSourceMatcher(state) {
    let heroIds, petIds
    return (source) =>
        resolvePlayerDamageSource(state, source, (id) => {
            heroIds ??= new Set(
                [...state.player.heros_info.heros, ...temporaryHeroes(state)].map((actor) => String(actor.guid)),
            )
            if (heroIds.has(id)) return true
            // Hero-only reports need not scan a potentially large pet roster.
            petIds ??= new Set([...petView(state), ...temporaryPets(state)].map((actor) => String(actor.guid)))
            return petIds.has(id)
        })
}

// A creator chain is distinct from an actor's pet/master association. Each
// link must have an accepted current-connection CreateSummon receipt.
export function registeredWorldSummonChain(c, source) {
    const battle = c.state.combat
    if (!c.combatSessionId || battle?.map_id !== c.state.world.map_id || battle.summonSession !== c.combatSessionId)
        return null
    const nodes = [],
        seen = new Set()
    let id = String(source ?? '0')
    while (battle.summons?.[id]) {
        if (seen.has(id) || seen.size >= 16) return null
        seen.add(id)
        const row = currentSummonRecord(c, id)
        if (!row) return null
        nodes.push({ id, type: row.summon_type, configId: row.config_id })
        id = String(row.owner_id ?? '0')
    }
    return nodes.length && id !== '0' ? { nodes, owner: id } : null
}
