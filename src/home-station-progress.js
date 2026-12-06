import policy from '../configs/home-station-progress-policy.json' with { type: 'json' }
import { hasProvenPreciseStation } from './home-station-lock.js'

export function homeStationProgressRule(tables, tokens) {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.enabled === true &&
        policy.condition === 15025 &&
        policy.target === 1 &&
        policy.source === 'current-proven-explicit-fixed-station-binding' &&
        policy.legacyFlagAlone === false &&
        policy.removedHistoryBackfill === false &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15025 &&
        tokens[1] === 1 &&
        tables.find('common_condition', 15025)?.name === 'HomePetStationFit'
    )
}
export function homeStationProgressValue(tables, state, tokens, facts = new Map()) {
    if (!homeStationProgressRule(tables, tokens)) return null
    const key = 'proven-first-home-precision-station'
    if (!facts.has(key)) facts.set(key, hasProvenPreciseStation(tables, state))
    return Number(facts.get(key))
}
