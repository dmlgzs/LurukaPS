import { heroView, petView } from './roster-draft.js'
import { actorGuidMatcher } from './roster-index.js'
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
// Only membership is stable during a report. Follow live owner links on
// every lookup, including after a summon changes sides or a form ends.
function rosterMatcher(state, batch) {
    let heroes, pets, trialHeroes, trialPets
    return (id) => {
        heroes ??= actorGuidMatcher(heroView(state), batch)
        if (heroes(id)) return true
        trialHeroes ??= temporaryHeroes(state)
        if (trialHeroes.some((actor) => String(actor.guid) === id)) return true
        pets ??= actorGuidMatcher(petView(state), batch)
        if (pets(id)) return true
        trialPets ??= temporaryPets(state)
        return trialPets.some((actor) => String(actor.guid) === id)
    }
}
export function isPlayerDamageSource(state, source) {
    return resolvePlayerDamageSource(state, source, rosterMatcher(state, false))
}
export function playerDamageSourceMatcher(state) {
    const owned = rosterMatcher(state, true)
    return (source) => resolvePlayerDamageSource(state, source, owned)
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
