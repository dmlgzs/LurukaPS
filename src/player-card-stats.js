import { achievementPoints } from './achievements.js'
import { permanentHeroCount } from './hero-count-progress.js'
import { readDraftField } from './dirty-rows.js'
import { handbookPlan } from './pet-handbook.js'
import { petView } from './roster-draft.js'
import { isCanonicalPetGuid, isTemporaryPet } from './pet-guid.js'
import { hiddenTaskPetGuids } from './task-pet-presentation.js'
import { isRetiredPetConfig } from './pet-model-presentation.js'

// PagePlayerCard.RefreshPetStats counts instances in GetOwnPetDic. The
// colorful and flash labels are wired to colorMatId and HasFlashGene.
function specialCounts(tables, state, stand) {
    const owner = state.player.basic_info.id
    const hidden = state.taskPetChoices ? new Set(hiddenTaskPetGuids(tables, state)) : null
    let colorful = 0,
        flash = 0,
        color = 0
    for (const pet of petView(state) ?? []) {
        if (!pet.special && !pet.colorful) continue
        if (
            hidden?.has(pet.guid) ||
            !isCanonicalPetGuid(pet.guid, owner) ||
            isTemporaryPet(pet) ||
            isRetiredPetConfig(tables, pet.config_id)
        )
            continue
        if (pet.colorful > 0) colorful++
        if (pet.special === 2 || pet.special === 3 || pet.special === 5) flash++
        if (pet.special === 1 || pet.special === 3) color++
    }
    if (
        colorful === (stand.colorful_pet_count ?? 0) &&
        flash === (stand.flash_pet_count ?? 0) &&
        color === (stand.color_pet_count ?? 0)
    )
        return
    return { colorful_pet_count: colorful, flash_pet_count: flash, color_pet_count: color }
}

// Public queries read only basic_info. Materialize these counters on their
// source transitions, never when paging other players or editing decorations.
export function refreshCardStats(
    tables,
    state,
    { points = true, heroes = true, pets = true, appearances = false } = {},
) {
    const stand = readDraftField(state.player, 'basic_info')?.stand_plates
    if (!stand) return false
    // 11020 includes discovered species. 6517.record_pets and condition
    // 33001 are narrower and must not be used as the card total.
    let petCount = stand.pet_count
    if (pets) {
        petCount = 0
        for (const key of Object.keys(readDraftField(state, 'petHandbook') ?? {}))
            if (handbookPlan(tables, Number(key))) petCount++
    }
    const heroCount = heroes ? permanentHeroCount(tables, state) : stand.hero_count
    const point = points ? achievementPoints(tables, state) : stand.achievement_point
    const special = appearances && specialCounts(tables, state, stand)
    if (!special && petCount === stand.pet_count && heroCount === stand.hero_count && point === stand.achievement_point)
        return false
    state.player.basic_info.stand_plates = {
        ...stand,
        ...special,
        achievement_point: point,
        hero_count: heroCount,
        pet_count: petCount,
    }
    return true
}
