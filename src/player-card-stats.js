import { achievementPoints } from './achievements.js'
import { permanentHeroCount } from './hero-count-progress.js'
import { readDraftField } from './dirty-rows.js'
import { handbookPlan } from './pet-handbook.js'

// Public queries read only basic_info. Materialize these counters on their
// source transitions, never when paging other players or editing decorations.
export function refreshCardStats(tables, state, { points = true, heroes = true, pets = true } = {}) {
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
    if (petCount === stand.pet_count && heroCount === stand.hero_count && point === stand.achievement_point)
        return false
    state.player.basic_info.stand_plates = {
        ...stand,
        achievement_point: point,
        hero_count: heroCount,
        pet_count: petCount,
    }
    return true
}
