import { crisisClearCount, crisisDifficultyClearCount } from './crisis-dungeons.js'
import policy from '../configs/crisis-difficulty-progress-policy.json' with { type: 'json' }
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
            (positive(tokens[1]) && tables.get('dungeon_crisiscrusade').some((row) => row.difficulty === tokens[1]))) &&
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
