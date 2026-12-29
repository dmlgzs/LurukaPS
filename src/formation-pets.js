import { petView, heroView } from './roster-draft.js'
import { actorReader } from './roster-index.js'

// Only the active team mirrors worn pets. Inactive slots may name a different
// pet (including a worker), or explicitly have no pet.
export function reconcileFormationPets(state) {
    const heroById = actorReader(heroView(state))
    const petById = actorReader(petView(state))
    let changed = false
    for (const manager of state.player.group_mgrs ?? []) {
        if (manager.type !== 1) continue
        for (const group of manager.groups ?? []) {
            if (group.id === 0) continue
            for (const slot of group.heros ?? []) {
                const hero = heroById(String(slot.hero_id ?? '0'))
                const reserve = group.id !== manager.cur_group && slot.pet_id != null
                const pet = hero && petById(String((reserve ? slot.pet_id : hero.pet_id) ?? '0'))
                const id = pet && (reserve || pet.hero_id === hero.guid) ? pet.guid : '0'
                if (slot.pet_id !== id) {
                    slot.pet_id = id
                    changed = true
                }
            }
        }
    }
    return changed
}
