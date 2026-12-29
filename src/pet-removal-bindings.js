import { readDraftBranch, readDraftField } from './dirty-rows.js'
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
    for (const manager of readDraftField(state.player, 'group_mgrs') ?? [])
        for (const group of manager.groups ?? []) for (const slot of group.heros ?? []) keep(equipped, slot.pet_id)
    const home = readDraftBranch(state, 'home')
    for (const id of readDraftField(home, 'stationPets') ?? []) keep(stationed, id)
    for (const build of readDraftField(home, 'builds') ?? []) {
        keep(stationed, build.station_pet_guid)
        keep(stationed, build.collect_build_data?.pet_guid)
        keep(stationed, build.auto_info?.plant_pet)
        keep(stationed, build.auto_info?.water_pet)
        keep(stationed, build.auto_info?.harvest_pet)
        // HomeBuildPetCanteen carries PetEatInfo, older saves may contain IDs.
        for (const meal of build.pet_canteen?.pets ?? []) {
            if (meal?.finish_time && meal.finish_time <= now) continue
            keep(stationed, meal?.pet_guid ?? meal)
        }
    }
    for (const ranch of Object.values(readDraftField(home, 'ranches') ?? {})) {
        keep(stationed, ranch.harvest_pet)
        for (const slot of ranch.product_pets ?? []) keep(stationed, slot.pet_guid)
    }
    return { trial, equipped, stationed }
}
