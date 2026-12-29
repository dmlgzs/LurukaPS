import { readDraftField } from './dirty-rows.js'
import { homeWorkerIds } from './home-worker-bindings.js'
import { heroView } from './roster-draft.js'
import { temporaryHeroes, temporaryPets } from './trial-actors.js'

// Only ordinary inactive presets can lose a reference. Group zero, active teams
// and non-world managers retain their existing protection.
function isReserve(manager, group) {
    return manager.type === 1 && manager.cur_group > 0 && group.id > 0 && group.id !== manager.cur_group
}

// The roster and the holders of an assignment are separate saved records.
// Index only live bindings, once for the whole removal request. Past rewards,
// display pedestals and future duel presets do not block permanent removal.
export function petRemovalBindings(state, now) {
    const trial = new Set(temporaryPets(state).map((p) => String(p.guid)))
    const equipped = new Set(),
        stationed = new Set()
    const keep = (set, id) => {
        if (id && id !== '0') set.add(String(id))
    }
    for (const hero of [...heroView(state), ...temporaryHeroes(state)]) {
        keep(equipped, hero.pet_id)
        keep(equipped, hero.trial_pet)
    }
    for (const manager of readDraftField(state.player, 'group_mgrs') ?? []) {
        for (const group of manager.groups ?? []) {
            if (isReserve(manager, group)) continue
            for (const slot of group.heros ?? []) keep(equipped, slot.pet_id)
        }
    }
    for (const id of homeWorkerIds(state, { includeIdle: true, now })) keep(stationed, id)
    return { trial, equipped, stationed }
}

// LOCAL: clear presets only after the entire selection has passed validation.
// 5981 sends independent team rows. Explicit zero prevents 5982 from inheriting
// the hero's current partner when the saved team is activated later.
export function detachReservePets(c, ids) {
    const { player } = c.state
    const managers = readDraftField(player, 'group_mgrs') ?? []
    const index = managers.findIndex((m) => m.type === 1)
    const manager = managers[index]
    const changed = []
    for (const [i, group] of (manager?.groups ?? []).entries()) {
        if (!isReserve(manager, group)) continue
        let edited
        for (const [j, slot] of (group.heros ?? []).entries()) {
            if (!ids.has(String(slot.pet_id))) continue
            edited ??= player.group_mgrs[index].groups[i]
            edited.heros[j].pet_id = '0'
        }
        if (edited) changed.push(edited)
    }
    if (changed.length)
        c.pushBefore('CSProtoSyncPlayerData', {
            group_mgrs: [{ type: manager.type, cur_group: manager.cur_group, src: 1, groups: changed }],
        })
}
