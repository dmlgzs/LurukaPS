import policy from '../configs/character-heal-policy.json' with { type: 'json' }
import { createCharacterHealingSource, characterHealingSourceMatcher } from './character-heal-core.js'

export const characterHealSource = createCharacterHealingSource(policy, {
    condition: 16068,
    conditionName: 'AnaisHeal',
    heroId: 112002,
    stateKey: 'characterHealProgress',
    sourceKey: 'character-heal',
    source: 'current-active-hero-and-published-healing-skill',
})
export const characterHealRule = characterHealSource.rule
export const characterHealValue = characterHealSource.value
export const recordCharacterHeal = characterHealSource.record
export function characterHealMatcher(c) {
    const match = characterHealingSourceMatcher(c, [characterHealSource])
    return (hurt, previousHp, hp) => match(hurt, previousHp, hp) === characterHealSource.condition
}
