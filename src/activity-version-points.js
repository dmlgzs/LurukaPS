import policy from '../configs/activity-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// The client displays the last reward's value as the event-wide total.
// Do not combine unrelated thresholds into a single counter.
export function versionPointRules(tables, events, groups) {
    const rules = new Map()
    for (const event of events) {
        if (event.type !== 300) continue
        const limit = Number(tables.get('game').find((r) => r.title === 'VERSION_ACTIVITY_GAME_EVENT_MAX')?.value)
        const tiers = groups.get(event.id) ?? []
        if (
            !positive(limit) ||
            !tiers.length ||
            tables.find('common_condition', 81701)?.name !== 'VersionActivityEventNumCum'
        )
            continue
        let threshold
        const valid = tiers.every((row) => {
            const leaves = finishConditionLeaves(row.finishCondition)
            if (leaves.length !== 1) return false
            const [kind, id, required, target, ...extra] = leaves[0]
            threshold ??= required
            return (
                kind === 81701 &&
                id === event.id &&
                positive(required) &&
                required === threshold &&
                positive(target) &&
                target === row.para &&
                target <= limit &&
                !extra.length
            )
        })
        if (valid) rules.set(event.id, { event, threshold, limit })
    }
    return rules
}

export function versionPoints(state, rule) {
    const progress = readDraftField(state, 'activities')?.[rule.event.id]?.versionPoints
    if (progress === undefined) return 0
    ensure(
        positive(progress?.points) && Number.isSafeInteger(progress.day),
        'Invalid saved activity points',
        ErrorCode.ActivityDataNone,
    )
    return Math.min(rule.limit, progress.points)
}

export function creditVersionPoints(c, before, day) {
    const catalog = c.activityCatalog
    if (!catalog?.versionPoints?.size || day.active <= before) return
    for (const rule of catalog.versionPoints.values()) {
        const { event, threshold, limit } = rule
        if (
            before >= threshold ||
            day.active < threshold ||
            catalog.guideIssues.has(event.id) ||
            catalog.rewardCardClosed(c.state, event.id) ||
            !catalog.active(event, c.state, c.now)
        )
            continue
        const entry = catalog.entry(c.state, event.id)
        const points = versionPoints(c.state, rule)
        if (points >= limit || entry.versionPoints?.day >= day.key) continue
        ensure(positive(policy.versionPointsPerDay), 'Invalid activity daily point increment', ErrorCode.GameConfig)
        entry.versionPoints = { points: Math.min(limit, points + policy.versionPointsPerDay), day: day.key }
        catalog.notifyOne(c, event)
    }
}
