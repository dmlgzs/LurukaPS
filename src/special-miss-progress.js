import { markAchievementSource } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const maximum = 0xffffffffffffffffn
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

export function specialMissRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[0] === 13089 &&
        tokens[1] > 0 &&
        tables.find('common_condition', 13089)?.name === 'SpecialMiss'
    )
}

function progress(state) {
    const saved = state.specialMissProgress
    if (saved === undefined) return { version: 1, count: '0' }
    ensure(
        saved &&
            typeof saved === 'object' &&
            !Array.isArray(saved) &&
            saved.version === 1 &&
            typeof saved.count === 'string' &&
            saved.count.length <= 20 &&
            /^(0|[1-9]\d*)$/.test(saved.count) &&
            BigInt(saved.count) <= maximum,
        'Malformed committed perfect-dodge progress',
        ErrorCode.GameConfig,
    )
    return saved
}

export function specialMissValue(tables, state, tokens) {
    if (!specialMissRule(tables, tokens)) return null
    const count = BigInt(progress(state).count)
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}

// CURRENT_CLIENT_STATIC: SkillUtility.DodgeEnterWitchTime 0600fb9c emits
// exactly9904/13089/[1] after the local successful perfect-dodge effects.
// This is a LOCAL client-declared occurrence, not server collision validation.
// The request has no event identity: transport ReplayWindow covers same-session
// retries, but cannot prove cross-connection deduplication. Never import the old
// bounded telemetry list as cumulative history or restrict legitimate trial use.
export function recordSpecialMiss(c, request) {
    if (request.key !== 13089) return false
    ensure(
        Array.isArray(request.args) && request.args.length === 1 && request.args[0] === 1,
        'Perfect-dodge report does not match its current producer',
        ErrorCode.InvalidArgument,
    )
    ensure(
        specialMissRule(c.tables, [13089, 1]),
        'Perfect-dodge condition configuration is unavailable',
        ErrorCode.GameConfig,
    )
    const count = BigInt(progress(c.state).count)
    if (count < maximum) {
        markAchievementSource(c.state, 'special-miss')
        c.state.specialMissProgress = { version: 1, count: String(count + 1n) }
    }
    return true
}
