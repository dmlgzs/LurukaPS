import { readDraftField } from './dirty-rows.js'
import { homeWorkerIds } from './home-worker-bindings.js'
import { heroView } from './roster-draft.js'
import { temporaryHeroes, temporaryPets } from './trial-actors.js'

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
    // LOCAL: inactive regular formations keep their own pet GUIDs even with hero_id=0.
    // Require explicit removal from every saved slot before irreversible consumption.
    for (const manager of readDraftField(state.player, 'group_mgrs') ?? [])
        for (const group of manager.groups ?? []) for (const slot of group.heros ?? []) keep(equipped, slot.pet_id)
    for (const id of homeWorkerIds(state, { includeIdle: true, now })) keep(stationed, id)
    return { trial, equipped, stationed }
}
