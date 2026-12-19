import policy from '../configs/growup-achievement-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

export function requireGrowupAchievementPolicy() {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.officiallyVerified === false &&
            policy.debtSpent === 'future-accepted-event-shortfalls-only-no-history-backfill' &&
            policy.skillLevel === 'distinct-current-run-attributes-at-table-SSS-threshold',
        'LOCAL cultivation achievement policy is unavailable',
        ErrorCode.GameConfig,
    )
}

export function growupDebtSpent(entry) {
    const progress = entry?.growupAchievementProgress
    if (progress === undefined) return 0
    ensure(
        progress?.version === 1 && uint(progress.debt_spent),
        'Cultivation achievement progress is damaged',
        ErrorCode.GameConfig,
    )
    return progress.debt_spent
}

export function recordGrowupDebtSpent(entry, amount) {
    requireGrowupAchievementPolicy()
    const total = growupDebtSpent(entry) + amount
    ensure(uint(amount) && uint(total), 'Cultivation achievement counter overflow', ErrorCode.GameConfig)
    entry.growupAchievementProgress = { version: 1, debt_spent: total }
}
