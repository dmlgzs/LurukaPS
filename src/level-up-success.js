import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const initial = Object.freeze({ version: 1, hero: false, soul: false, revision: 0 })
export function levelUpSuccessFacts(state) {
    const value = state.levelUpSuccesses
    if (value === undefined) return initial
    ensure(
        value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            value.version === 1 &&
            typeof value.hero === 'boolean' &&
            typeof value.soul === 'boolean' &&
            value.revision === Number(value.hero) + Number(value.soul),
        'Malformed successful level-up source',
        ErrorCode.GameConfig,
    )
    return value
}

// Current two goals only require one genuine success. This does not choose a
// per-request or per-level counting policy for hypothetical larger thresholds.
export function levelUpSuccessRule(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        [15000, 15001].includes(tokens[0]) &&
        tokens[1] === 0 &&
        tokens[2] === 1
    )
}
export function levelUpSuccessValue(state, tokens) {
    if (!levelUpSuccessRule(tokens)) return null
    return Number(levelUpSuccessFacts(state)[tokens[0] === 15000 ? 'hero' : 'soul'])
}

// The caller supplies the levels around its paid, validated mutation. Current
// levels, old daily counters, and login projections never create this fact.
export function recordLevelUpSuccess(state, kind, entity, previous, next) {
    ensure(['hero', 'soul'].includes(kind), 'Invalid level-up source kind', ErrorCode.GameConfig)
    ensure(
        Number.isSafeInteger(previous) && previous > 0 && Number.isSafeInteger(next) && next >= previous,
        'Invalid successful level-up transition',
        ErrorCode.GameConfig,
    )
    if (
        next === previous ||
        (kind === 'hero' && (entity.trail || entity.trial || entity.type === 2)) ||
        (kind === 'soul' && entity.zombie)
    )
        return false
    const roster = kind === 'hero' ? state.player.heros_info.heros : state.player.soulessence_infos.soulessences
    ensure(
        roster.includes(entity) && (kind === 'hero' ? entity.hero_lv : entity.lv) === next,
        'Level-up source is not the saved owned actor',
        ErrorCode.GameConfig,
    )
    const previousFacts = levelUpSuccessFacts(state)
    if (previousFacts[kind]) return false
    state.levelUpSuccesses = { ...previousFacts, [kind]: true, revision: previousFacts.revision + 1 }
    return true
}
