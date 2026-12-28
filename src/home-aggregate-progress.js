import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function progress(state) {
    const value = state.homeAggregateClaimProgress
    if (value === undefined) return { version: 1, count: 0, revision: 0 }
    ensure(
        value && !Array.isArray(value) && value.version === 1 && uint(value.count) && uint(value.revision),
        'Invalid home aggregate claim progress',
        ErrorCode.GameConfig,
    )
    return value
}
export function homeAggregateClaimCount(state) {
    return progress(state).count
}
export function recordHomeAggregateClaim(state) {
    const old = progress(state)
    state.homeAggregateClaimProgress = {
        version: 1,
        count: Math.min(0xffffffff, old.count + 1),
        revision: Math.min(0xffffffff, old.revision + 1),
    }
}
