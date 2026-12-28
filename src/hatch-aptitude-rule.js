import policy from '../configs/hatch-aptitude-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
export function hatchAptitudeEnabled() {
    return policy.enabled === true && policy.approved === true
}
export function hatchAptitudePolicy({ accepting = true } = {}) {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            (!accepting || hatchAptitudeEnabled()) &&
            policy.model === 'builder-best-of-candidates-v1' &&
            policy.range === 'builder-talentRange-per-dimension' &&
            policy.tie === 'keep-earlier-candidate' &&
            policy.parameterScale === 10000 &&
            uint(policy.maximumCandidates) &&
            policy.maximumCandidates > 0,
        'Hatch aptitude model is unavailable',
        ErrorCode.FunctionClosed,
    )
    return policy
}
export function hatchAptitudeRule(row) {
    ensure(
        row?.affixtype === 1 && [1, 2].includes(row.type),
        'Hatch aptitude affix type is not implemented',
        ErrorCode.FunctionClosed,
    )
    ensure(
        uint(row.id) &&
            row.id > 0 &&
            uint(row.effectvalue1) &&
            row.effectvalue1 <= 10000 &&
            typeof row.effectvalue2 === 'string',
        'Malformed hatch aptitude affix',
        ErrorCode.GameConfig,
    )
    const parts = row.effectvalue2.split('|')
    ensure(
        parts.length === 2 && parts.every((p) => /^\d+$/.test(p)),
        'Malformed hatch aptitude parameters',
        ErrorCode.GameConfig,
    )
    const [rate, offset] = parts.map(Number)
    ensure(uint(rate) && uint(offset), 'Hatch aptitude parameters overflow', ErrorCode.GameConfig)
    return { id: row.id, type: row.type, permyriad: row.type === 2 ? 10000 : row.effectvalue1, rate, offset }
}
