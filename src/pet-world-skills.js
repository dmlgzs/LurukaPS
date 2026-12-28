import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// Profile skills are shared by 5988 and 6517. Module 4 adds the species'
// movement slots. Arena skills are published separately by arenaPetSkills.
const catalogs = new WeakMap()
function slotsFor(tables, pet) {
    const config = tables.find('pet', pet.config_id)
    if (!config) return
    let slots = catalogs.get(config)
    if (slots) return slots
    slots = new Map()
    for (const field of ['mountSkill', 'blinkSkillList', 'kiboBPropertyskillList']) {
        for (const token of String(config[field] || '')
            .split('|')
            .filter(Boolean)) {
            const parts = token.split('#').map(Number)
            const [skill_slot, skill_id, variant] = parts
            ensure(
                parts.length === (field === 'blinkSkillList' ? 3 : 2) &&
                    Number.isSafeInteger(skill_slot) &&
                    skill_slot > 0 &&
                    Number.isSafeInteger(skill_id) &&
                    skill_id > 0,
                'Invalid pet movement or duel skill',
                ErrorCode.GameConfig,
            )
            // A second blink variant is an alternative for the same slot.
            if (field === 'blinkSkillList' && variant !== 1) continue
            slots.set(skill_slot, { field, skill_id })
        }
    }
    catalogs.set(config, slots)
    return slots
}

export function petProfileSkills(tables, pet) {
    if (!pet?.inherent_skills?.length || !pet.config_id || pet.abyss) return pet
    const slots = slotsFor(tables, pet)
    if (!slots?.size || !pet.inherent_skills.some((s) => slots.has(s.skill_slot))) return pet
    return { ...pet, inherent_skills: pet.inherent_skills.filter((s) => !slots.has(s.skill_slot)) }
}

export function petWorldSkills(tables, pet, includeMount = true) {
    const saved = pet.inherent_skills ?? []
    const slots = slotsFor(tables, pet)
    if (!slots?.size) return saved
    const skills = saved.filter((s) => !slots.has(s.skill_slot))
    for (const [skill_slot, { field, skill_id }] of slots) {
        if (field === 'kiboBPropertyskillList' || (!includeMount && field === 'mountSkill')) continue
        const existing = saved.find((s) => s.skill_slot === skill_slot && s.skill_id === skill_id)
        skills.push(existing ?? { skill_slot, skill_id, skill_lv: 1, type: 0 })
    }
    return skills
}
