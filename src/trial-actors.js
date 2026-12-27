import { observeAcceptedHeroVitals, invalidateTrackedHeroes, invalidateMedicineContext } from './medicine-state.js'
import { effectiveFormationManager } from './formation-scope.js'
import { detachBattlePets } from './pet-combat-retirement.js'
export function retireTrialActors(state, actors) {
    const active = activeFormationManager(state),
        group = active?.groups.find((row) => row.id === active.cur_group)
    if (group?.heros.some((slot) => actors.some((actor) => actor.guid === slot.hero_id)))
        invalidateMedicineContext(state, 'formation-identity-retirement')
    invalidateTrackedHeroes(
        state,
        actors.map((actor) => actor.guid),
        'trial-retirement',
    )
    const ids = new Set(state.retiredTrialActors ?? [])
    const pets = new Set()
    for (const actor of actors) {
        ids.add(actor.guid)
        // Trial templates can be issued again under the same GUID. Only
        // discard the actual copy, never its source or a retained slot.
        if (actor.config_id && (actor.type === 2 || actor.abyss)) pets.add(actor.guid)
    }
    detachBattlePets(state, pets)
    state.retiredTrialActors = [...ids].slice(-128)
}
// A report asks about the same sealed list for every row.
let sealedList, sealedIds
function wasRetired(list, id) {
    if (!list?.length) return false
    if (list !== sealedList) {
        if (!Object.isFrozen(list)) return list.includes(id)
        sealedList = list
        sealedIds = new Set(list)
    }
    return sealedIds.has(id)
}
export function isRetiredTrialActor(state, id) {
    return (
        wasRetired(state.retiredTrialActors, String(id)) &&
        ![...temporaryHeroes(state), ...temporaryPets(state)].some((actor) => actor.guid === String(id))
    )
}
export function temporaryHeroes(state) {
    const arena = state.npcArenaTrialTrainer
    return [
        ...(state.trialGroup?.heroes ?? []),
        ...(state.cultTrial?.heroes ?? []),
        ...(state.abyssRun && state.abyssRun.map_id === state.world?.map_id ? (state.abyssRun.heroes ?? []) : []),
        ...(arena && arena.map_id === state.world?.map_id && arena.duel_id === state.multiCampaign?.duel_id
            ? [arena.hero]
            : []),
    ]
}
export function temporaryPets(state) {
    return [
        ...(state.trialGroup?.pets ?? []),
        ...(state.cultTrial?.pets ?? []),
        ...(state.abyssRun && state.abyssRun.map_id === state.world?.map_id ? (state.abyssRun.pets ?? []) : []),
    ]
}
export function activeFormationManager(state) {
    return effectiveFormationManager(state)
}
// For callers that neither change nor keep the result.
export function readFormationManager(state) {
    return effectiveFormationManager(state, true)
}
