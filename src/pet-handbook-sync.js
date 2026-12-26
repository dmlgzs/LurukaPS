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
