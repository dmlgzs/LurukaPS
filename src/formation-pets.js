import { petView, heroView, editHeroes } from './roster-draft.js'
import { isHomeMap } from './home-formation.js'
import { actorReader } from './roster-index.js'

// Only the active team mirrors worn pets. Inactive slots may name a different
// pet (including a worker), or explicitly have no pet.
export function reconcileFormationPets(state, changedGroups) {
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
                    changedGroups?.add(group)
                    changed = true
                }
            }
        }
    }
    return changed
}

// A work assignment changes the live owner and its team before the worker
// callback. Other saved teams are references, not additional owners.
export function detachFormationWorker(c, pet) {
    const heros = []
    editHeroes(
        c.state,
        (h) => h.pet_id === pet.guid,
        (h) => {
            h.pet_id = '0'
            heros.push(h)
        },
    )
    if (!heros.length && (!pet.hero_id || pet.hero_id === '0')) return
    pet.hero_id = '0'
    const groups = new Set()
    reconcileFormationPets(c.state, groups)
    const delta = {}
    if (heros.length) delta.heros_info = { heros }
    if (groups.size) {
        const manager = c.state.player.group_mgrs.find((m) => m.type === 1)
        delta.group_mgrs = [{ ...manager, src: isHomeMap(c.tables, c.state) ? 1 : manager.src, groups: [...groups] }]
    }
    if (heros.length || groups.size) c.pushBefore('CSProtoSyncPlayerData', delta)
}
