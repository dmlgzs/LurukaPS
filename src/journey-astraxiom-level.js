import { astraxiomSnapshot } from './astraxiom.js'

const limits = new WeakMap()
function regionLimits(tables) {
    if (!limits.has(tables)) {
        // Reuse the submission catalogue validation. Region keys are map IDs,
        // not explore_oculus_area primary keys or pickup item IDs.
        const areas = astraxiomSnapshot(tables, {}).areas
        limits.set(
            tables,
            new Map(
                areas.map(({ area_id }) => [
                    area_id,
                    tables.get('explore_oculus').filter((stage) => stage.regionid === area_id).length + 1,
                ]),
            ),
        )
    }
    return limits.get(tables)
}
export function journeyAstraxiomLevelRule(tables, tokens) {
    return (
        tokens.length === 3 &&
        tokens[0] === 16042 &&
        tokens.slice(1).every((n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff) &&
        (regionLimits(tables).get(tokens[1]) ?? 0) >= tokens[2]
    )
}
function currentLevels(tables, state) {
    // Current SyncAreaInfo0601b6f8 stores claimedStage+1; its getter defaults
    // to1. The existing snapshot validates saved count/stage consistency.
    // Never derive a collection level from inventory, pickups or reward calls.
    return new Map(
        astraxiomSnapshot(tables, state).areas.map(({ area_id, claimed_stage }) => [area_id, claimed_stage + 1]),
    )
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
