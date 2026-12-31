import { isQueryDraft, readDraftField } from './query-draft.js'
import { projectCurrentBag } from './current-bag-presentation.js'
import { cultivationTrialLevels, heroSystemSkillLevels } from './hero-equipment.js'
import { ornamentPresentation } from './ornament-presentation.js'
import { trialPetPresentation } from './pet-model-presentation.js'
import { ownerCard } from './player-birthday.js'

function heroSkillPresentation(tables, value) {
    const info = value?.heros_info,
        heroes = info && readDraftField(info, 'heros')
    if (!Array.isArray(heroes) || !heroes.length) return value
    let changed = false
    let activeMain
    const projected = heroes.map((hero) => {
        // Temporary snapshot actors have their own lifecycle. GUID-only deltas
        // must not fabricate progression or overwrite the client's skill list.
        if (hero.trail || hero.type === 2 || hero.abyss || !hero.conf_id) return hero
        // 1.1 reads the active protagonist after applying roster rows.
        // Keep HT_MAIN for 1.0. Neither value follows the controlled teammate.
        if (hero.type === 1 && hero.guid) activeMain = hero.guid
        // HeroData.Populate reads both fields under ShouldSerializeHeroStar.
        // Old saves can have a grade but omit the zero-valued star field.
        if (hero.hero_star == null && Number.isInteger(hero.hero_grade)) {
            hero = { ...hero, hero_star: 0 }
            changed = true
        }
        if (!Number.isInteger(hero.hero_rank) || !Array.isArray(hero.system_skill_levels)) return hero
        const levels = heroSystemSkillLevels(tables, hero)
        if (
            levels.length === hero.system_skill_levels.length &&
            levels.every((level, slot) => level === hero.system_skill_levels[slot])
        )
            return hero
        changed = true
        return { ...hero, system_skill_levels: levels }
    })
    if (!changed && !activeMain && !isQueryDraft(info)) return value
    // Encoding must not copy the roster into the request.
    const view = {}
    for (const key of Object.keys(info)) view[key] = readDraftField(info, key)
    if (changed) view.heros = projected
    if (activeMain) view.active_main_hero_guid = activeMain
    return { ...value, heros_info: view }
}

// The shared technology wallet is mirrored in server attributes for accounting.
// The current client consumes it through SCHomeSync.technology.point instead:
// its legacy Lua currency reader interprets 205 as technology category 5.
function playerData(value, context) {
    if (context) {
        value = projectCurrentBag(context.tables, value, context.protocol)
        value = heroSkillPresentation(context.tables, value)
    }
    if (value?.basic_info?.birthday) {
        const basic = ownerCard(value.basic_info)
        if (basic !== value.basic_info) value = { ...value, basic_info: basic }
    }
    const attrs = value?.attr_infos?.attrs
    if (!Array.isArray(attrs) || !attrs.some((row) => row?.attr_id === 205)) return value
    return {
        ...value,
        attr_infos: { ...value.attr_infos, attrs: attrs.filter((row) => row?.attr_id !== 205) },
    }
}

const messageNames = new Map()
function messageName(schema) {
    let name = messageNames.get(schema)
    if (name === undefined) messageNames.set(schema, (name = schema.split('.').at(-1)))
    return name
}
export function playerDataWire(schema, value, context) {
    switch (messageName(schema)) {
        case 'SCPetInfoSync':
            // SkillService.PetInfoHandler reads petInfos.fightInfoes even on
            // a box lock or collection-only update. An empty bag owns the list.
            return value && value.pet_infos === undefined ? { ...value, pet_infos: {} } : value
        case 'CSTrialDatas': {
            if (!context?.tables || !value) return value
            const trial_heros = value.trial_heros?.map((hero) => {
                const levels = cultivationTrialLevels(context.tables, hero)
                if (!levels) return hero
                const row = { ...hero, type: 2, system_skill_levels: levels }
                // Cultivation keeps the assigned GUID in pet_id internally.
                // OnSocket_CSProtoTrialDatas compares trialPet for changes,
                // while petId is reserved for a permanent companion.
                if (hero.pet_id && BigInt(hero.pet_id) >> 56n === 9n) {
                    row.trial_pet = hero.pet_id
                    row.pet_id = '0'
                }
                return row
            })
            const trial_pets = value.trial_pets?.map((pet) => trialPetPresentation(context.tables, pet))
            return { ...value, trial_heros, trial_pets }
        }
        case 'SCUpdateOrnament':
        case 'SCGetAllEquipOrnament':
            return context?.tables ? ornamentPresentation(context.tables, value) : value
        case 'PlayerData':
            return playerData(value, context)
        case 'SCEnterGame':
        case 'SCCreatePlayer': {
            const data = playerData(value?.data, context)
            return data === value?.data ? value : { ...value, data }
        }
        default:
            return value
    }
}
