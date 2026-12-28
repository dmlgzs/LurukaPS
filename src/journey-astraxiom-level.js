import { astraxiomSnapshot, astraxiomStageLimit } from './astraxiom.js'
export function journeyAstraxiomLevelRule(tables, tokens) {
    return (
        tokens.length === 3 &&
        tokens[0] === 16042 &&
        tokens.slice(1).every((n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff) &&
        astraxiomStageLimit(tables, tokens[1]) >= tokens[2]
    )
}
function currentLevels(tables, state) {
    // 9148 identifies completed stages. Both 9900 and 11880 report
    // these for 16042. Only the altar UI adds one for the next stage.
    return new Map(astraxiomSnapshot(tables, state).areas.map(({ area_id, claimed_stage }) => [area_id, claimed_stage]))
}
export function journeyAstraxiomLevelValue(tables, state, tokens, facts = new Map()) {
    if (!journeyAstraxiomLevelRule(tables, tokens)) return null
    const key = 'astraxiom-current-region-levels'
    if (!facts.has(key)) facts.set(key, currentLevels(tables, state))
    return facts.get(key).get(tokens[1])
}
export function journeyAstraxiomLevelSignature(tables, state) {
    return [...currentLevels(tables, state)].map(([region, level]) => `${region}:${level}`).join(',')
}
