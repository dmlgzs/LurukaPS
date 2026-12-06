import policy from '../configs/terara-heal-policy.json' with { type: 'json' }
import { createCharacterHealingSource } from './character-heal-core.js'

export const teraraHealSource = createCharacterHealingSource(policy, {
    condition: 16055,
    conditionName: 'TeraraSkillHeal',
    heroId: 108001,
    stateKey: 'teraraHealProgress',
    sourceKey: 'terara-heal',
    source: 'current-normal-attack-control-derived-heal',
    slots: [2],
})
export const teraraHealRule = teraraHealSource.rule
export const teraraHealValue = teraraHealSource.value
