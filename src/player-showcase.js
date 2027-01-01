import { mainHeroRarity } from './hero-grade.js'
import { readDraftField } from './dirty-rows.js'
import { sameData } from './plain-data.js'
import { heroView, petByGuid } from './roster-draft.js'
import { findActor } from './roster-index.js'

export function shownPet(pet, pos) {
    const { guid, config_id: id, lv, rank, special, color, grade, colorful, soul_link_level } = pet
    return {
        guid,
        id,
        lv,
        pos,
        rank: rank ?? 0,
        special: special ?? 0,
        color: color ?? 0,
        grade: grade ?? 0,
        colorful: colorful ?? 0,
        soul_link_level: String(soul_link_level ?? 0),
    }
}

export function shownHero(hero, pos, config) {
    return {
        id: hero.guid,
        config: hero.conf_id,
        lv: hero.hero_lv,
        pos,
        star: hero.hero_star ?? 0,
        skin: hero.hero_skin ?? hero.conf_id,
        // Without an override the viewer's own protagonist grade can change this frame.
        ...(hero.type === 1 && config ? { rarity: mainHeroRarity(config, hero.hero_grade ?? 0) } : {}),
    }
}

// The card holds a copy of the selected actors, not live references.
// Preserve explicit empty positions and unrelated selections such as achievements.
export function refreshPlayerShowcase(tables, state, heroes = true, pets = true) {
    const info = readDraftField(state.player, 'basic_info')?.info
    if (!info) return
    let changed
    function update(key, resolve) {
        const rows = info[key]
        if (!rows?.length) return
        const next = rows.map(resolve).filter(Boolean)
        if (!sameData(rows, next)) (changed ??= { ...info })[key] = next
    }
    if (heroes && info.hero?.length) {
        const list = heroView(state)
        update('hero', (row) => {
            const hero = findActor(list, String(row.id))
            return (
                hero &&
                !hero.trail &&
                hero.type !== 2 &&
                shownHero(hero, row.pos, hero.type === 1 ? tables.find('hero', hero.conf_id) : undefined)
            )
        })
    }
    if (pets)
        update('pet', (row) => {
            const pet = petByGuid(state, String(row.guid))
            return pet && shownPet(pet, row.pos)
        })
    if (changed) state.player.basic_info.info = changed
}
