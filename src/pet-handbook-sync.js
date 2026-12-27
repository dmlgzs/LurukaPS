import { readDraftField } from './dirty-rows.js'
import { heroModules, petModules } from './battle.js'
import { petView } from './roster-draft.js'
import { temporaryHeroes } from './trial-actors.js'
import { petHandbookAttributes, takePetHandbookSync, recordHandbookSkill } from './pet-handbook.js'

// A handbook upgrade can affect every member of one element, including
// older pets. Compare resolved bonuses once per species for this update.
export function handbookAttributeChanges(tables, state, previous) {
    const current = readDraftField(state, 'petHandbookBonuses')
    if (previous === current) return
    const changed = new Map()
    return (pet) => {
        if (pet.type === 2) return false
        if (!changed.has(pet.config_id)) {
            const before = petHandbookAttributes(tables, state, pet, previous ?? null)
            const after = petHandbookAttributes(tables, state, pet, current ?? null)
            changed.set(
                pet.config_id,
                before.size !== after.size || [...before].some(([id, value]) => after.get(id) !== value),
            )
        }
        return changed.get(pet.config_id)
    }
}
// Favor changes the pet's inheritance and the carrier's module 11.
// Handbook counters alone have no combat effect. When an actual bonus
// changes, include its other recipients and read their carriers for inheritance.
export function petGrowthBattleScope(c, target, previous) {
    const { favorChanged, attributesChanged } = c.petGrowth
    const changed = handbookAttributeChanges(c.tables, c.state, previous)
    if (!changed && !favorChanged && !attributesChanged) return null
    const growthPets = changed ? petView(c.state).filter((p) => p.guid === target.guid || changed(p)) : [target]
    const actorIds = new Set(),
        refreshActorIds = new Set()
    for (const pet of growthPets) {
        actorIds.add(pet.guid)
        if (!pet.hero_id || pet.hero_id === '0') continue
        refreshActorIds.add(pet.hero_id)
        if (favorChanged && pet.guid === target.guid) actorIds.add(pet.hero_id)
    }
    return { growthPets, actorIds, refreshActorIds }
}
export function syncHandbookAttributes(c, previous) {
    const changed = handbookAttributeChanges(c.tables, c.state, previous)
    if (!changed) return
    const selected = petView(c.state).filter(changed)
    if (!selected.length) return
    const heroes = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].map((h) =>
        heroModules(c.tables, c.state, h),
    )
    c.pushBefore('CSProtoHeroAttrInfoSync', { heros: selected.map((p) => petModules(c.tables, c.state, p, heroes)) })
    if (c.state.combat) {
        delete c.state.combat.energySpecs
        delete c.state.combat.energyActorKey
    }
}
export function recordAndSyncHandbookSkill(c, pet, request) {
    const previous = readDraftField(c.state, 'petHandbookBonuses')
    if (!recordHandbookSkill(c, pet, request)) return
    const payload = takePetHandbookSync(c.state)
    if (payload) c.pushBefore('CSProtoPetHandbookInfoSync', payload)
    syncHandbookAttributes(c, previous)
}
