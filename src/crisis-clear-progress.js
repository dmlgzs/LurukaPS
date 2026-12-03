import { crisisClearCount } from './crisis-dungeons.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// Current zero-filter goals explicitly say complete2/5/10 crisis challenges.
// Admit only their exact template. The constant1 and nonzero difficulty/star
// selectors have no restored general backend contract; do not extrapolate them.
export function crisisClearRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens[0] === 12253 &&
        tokens[1] === 0 &&
        tokens[2] === 1 &&
        positive(tokens[3]) &&
        tables.find('common_condition', 12253)?.name === 'DungeonEntrustMultipleStar'
    )
}

export function crisisClearValue(tables, state, tokens, facts = new Map()) {
    if (!crisisClearRule(tables, tokens)) return null
    const key = 'crisis:committed-clear-count'
    if (!facts.has(key)) facts.set(key, crisisClearCount(state))
    return facts.get(key)
}
