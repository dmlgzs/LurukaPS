import policy from '../configs/character-summon-damage-policy.json' with { type: 'json' }
import { createCharacterDamageSource, characterDamageSourceMatcher } from './character-damage-core.js'

export const characterSummonDamageSource = createCharacterDamageSource(policy, {
    condition: 16057,
    conditionName: 'LurukaSpawnDamage',
    heroId: 108002,
    stateKey: 'characterSummonDamageProgress',
    sourceKey: 'character-summon-damage',
    source: 'current-registered-monster-item-creator-chain',
    anchorTypes: [1, 2],
})
export const characterSummonDamageRule = characterSummonDamageSource.rule
export const characterSummonDamageValue = characterSummonDamageSource.value
export const recordCharacterSummonDamage = characterSummonDamageSource.record
export function characterSummonDamageMatcher(c) {
    const match = characterDamageSourceMatcher(c, [characterSummonDamageSource])
    return (source) => match(source) === characterSummonDamageSource.condition
}
