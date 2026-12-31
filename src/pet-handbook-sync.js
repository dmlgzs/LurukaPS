import { readDraftField } from './dirty-rows.js'
import { syncBattle } from './battle.js'
import { petView } from './roster-draft.js'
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
    return attributeScope(growthPets, favorChanged ? target.guid : null)
}
function attributeScope(growthPets, favorPetId) {
    const actorIds = new Set(),
        refreshActorIds = new Set()
    for (const pet of growthPets) {
        actorIds.add(pet.guid)
        if (!pet.hero_id || pet.hero_id === '0') continue
        refreshActorIds.add(pet.hero_id)
        if (pet.guid === favorPetId) actorIds.add(pet.hero_id)
    }
    return { growthPets, actorIds, refreshActorIds }
}
export function syncHandbookAttributes(c, previous) {
    const changed = handbookAttributeChanges(c.tables, c.state, previous)
    if (!changed) return
    const selected = petView(c.state).filter(changed)
    if (!selected.length) return
    // A signature cast can raise the handbook level mid-fight. Rebase
    // recorded life just as for a bonus earned through feeding.
    syncBattle({ ...c, push: c.pushBefore }, attributeScope(selected, null))
}
export function recordAndSyncHandbookSkill(c, pet, request, acceptedSignature) {
    const previous = readDraftField(c.state, 'petHandbookBonuses')
    if (!recordHandbookSkill(c, pet, request, acceptedSignature)) return
    const payload = takePetHandbookSync(c.state, c.tables)
    if (payload) c.pushBefore('CSProtoPetHandbookInfoSync', payload)
    syncHandbookAttributes(c, previous)
}
