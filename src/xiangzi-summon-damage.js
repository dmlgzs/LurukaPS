import policy from '../configs/xiangzi-summon-damage-policy.json' with { type: 'json' }
import { createCharacterDamageSource } from './character-damage-core.js'

// Use the same live creator proof and accepted-damage arithmetic as the
// existing summon sources, while preserving each character's own ledger.
export const xiangziSummonDamageSource = createCharacterDamageSource(policy, {
    condition: 16071,
    conditionName: 'XiangZiSpawnDamage',
    heroId: 101014,
    stateKey: 'xiangziSummonDamageProgress',
    sourceKey: 'xiangzi-summon-damage',
    source: 'current-registered-monster-item-creator-chain',
    anchorTypes: [1, 2],
})
export const xiangziSummonDamageRule = xiangziSummonDamageSource.rule
export const xiangziSummonDamageValue = xiangziSummonDamageSource.value
