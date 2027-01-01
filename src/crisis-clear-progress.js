import { isCrisisChallenge } from './crisis-kind.js'
import { crisisClearCount, crisisDifficultyClearCount, crisisVictoryFacts } from './crisis-dungeons.js'
import policy from '../configs/crisis-difficulty-progress-policy.json' with { type: 'json' }
import perfect from '../configs/crisis-perfect-progress-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.comparison === 'at-least' &&
        policy.source === 'committed-victory-difficulty-snapshot' &&
        policy.legacyWithoutDifficulty === 'ignore',
    'Crisis difficulty progress policy is unavailable',
    ErrorCode.GameConfig,
)

// The constant1 stays an exact current template. Nonzero selectors use the
// explicitly selected LOCAL minimum rule, not a recovered backend formula.
export function crisisClearRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens[0] === 12253 &&
        (tokens[1] === 0 ||
            (positive(tokens[1]) &&
                tables
                    .get('dungeon_crisiscrusade')
                    .some((row) => row.difficulty === tokens[1] && isCrisisChallenge(row)))) &&
        tokens[2] === 1 &&
        positive(tokens[3]) &&
        tables.find('common_condition', 12253)?.name === 'DungeonEntrustMultipleStar'
    )
}

export function crisisClearValue(tables, state, tokens, facts = new Map()) {
    if (!crisisClearRule(tables, tokens)) return null
    const key = 'crisis:committed-clear-count:' + tokens[1]
    if (!facts.has(key))
        facts.set(key, tokens[1] === 0 ? crisisClearCount(state) : crisisDifficultyClearCount(state, tokens[1]))
    return facts.get(key)
}

export function crisisAchievementRule(tables, tokens) {
    if (Array.isArray(tokens) && tokens[0] === 16035) {
        const row = tables.find('common_condition', 16035)
        return (
            tokens.length === 2 &&
            positive(tokens[1]) &&
            row?.name === 'DungeonEntrustMultiplePerfect' &&
            row.type === 0 &&
            perfect.version === 1 &&
            perfect.enabled === true &&
            perfect.origin === 'LOCAL' &&
            perfect.officiallyVerified === false &&
            perfect.condition === 16035 &&
            perfect.scope === 'committed-single-player-crisis-victories' &&
            perfect.downed === 'explicit-accepted-hero-deaths-equals-zero' &&
            perfect.legacyMissingFacts === 'ignore'
        )
    }
    if (
        !Array.isArray(tokens) ||
        ![15057, 15058].includes(tokens[0]) ||
        !tokens.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff)
    )
        return false
    const row = tables.find('common_condition', tokens[0]),
        difficulty = tokens[0] === 15057 ? tokens[1] : tokens[3]
    if (
        !positive(difficulty) ||
        !tables.get('dungeon_crisiscrusade').some((r) => r.difficulty === difficulty && isCrisisChallenge(r))
    )
        return false
    if (tokens[0] === 15057)
        return tokens.length === 3 && positive(tokens[2]) && row?.name === 'DungeonCrisiscrusadeHP' && row.type === 0
    // Multiplayer remains deferred. The mode1 selector comes from the current
    // single-player goal, not difftype or the client's PlayingManager class.
    return (
        tokens[0] === 15058 &&
        tokens.length === 5 &&
        tokens[1] === 1 &&
        positive(tokens[2]) &&
        positive(tokens[4]) &&
        row?.name === 'DungeonCrisiscrusadeTimeDif' &&
        row.type === 0
    )
}
export function crisisAchievementValue(tables, state, tokens, facts = new Map()) {
    if (!crisisAchievementRule(tables, tokens)) return null
    const key = 'crisis:verified-victory-facts'
    if (!facts.has(key)) facts.set(key, crisisVictoryFacts(state))
    if (tokens[0] === 16035)
        return facts.get(key).filter((row) => row.player_mode === 1 && row.hero_deaths === 0).length
    const minimum = tokens[0] === 15057 ? tokens[1] : tokens[3],
        maximumTime = tokens[0] === 15058 ? BigInt(tokens[2]) * 1000n : null
    return facts
        .get(key)
        .filter(
            (row) =>
                row.player_mode === 1 &&
                positive(row.difficulty) &&
                row.difficulty >= minimum &&
                (tokens[0] === 15057 ? row.hero_deaths === 0 : BigInt(row.clearance_time) <= maximumTime),
        ).length
}
