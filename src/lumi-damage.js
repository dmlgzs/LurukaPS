import policy from '../configs/lumi-damage-policy.json' with { type: 'json' }
import { createCharacterDamageSource } from './character-damage-core.js'
import { pairs } from './battle.js'

function resolveLumiAnchor(tables, config) {
    if (config.heroSkillSlot !== 3) return null
    const skillRoot = pairs(tables.find('hero', config.heroId)?.skillList).get(config.heroSkillSlot)
    if (!Number.isSafeInteger(skillRoot) || skillRoot <= 0 || !tables.find('skill', skillRoot)) return null
    const items = []
    for (const item of tables.get('battlefield_item')) {
        let skills
        try {
            skills = [...pairs(item.skillList).values()]
        } catch {
            continue
        }
        if (skills.some((id) => tables.find('skill', id)?.parentSkill === skillRoot)) items.push(item.id)
    }
    if (items.length !== 1) return null
    const id = items[0]
    return (nodes) => nodes.some((node) => node.type === 2 && node.configId === id)
}
export const lumiDamageSource = createCharacterDamageSource(policy, {
    condition: 16056,
    conditionName: 'LumiDamage',
    heroId: 107001,
    stateKey: 'lumiDamageProgress',
    sourceKey: 'lumi-damage',
    source: 'current-unique-skill2-child-item-creator-chain',
    anchorTypes: [2],
    resolveAnchor: resolveLumiAnchor,
})
export const lumiDamageRule = lumiDamageSource.rule
export const lumiDamageValue = lumiDamageSource.value
