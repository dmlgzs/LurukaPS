import policy from '../configs/condition-time-policy.json' with { type: 'json' }
import activityPolicy from '../configs/activity-policy.json' with { type: 'json' }
import { activityWindow } from './activity-access.js'
import { configTime, staticTimeRow, shopTimeDefinitions, mergeCommonTime } from './time-definitions.js'
import { mallCommonTimeDefinitions } from './mall-time-policy.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
// Arena simulation carries millisecond precision as fractional seconds. Time
// condition windows are closed epoch-second intervals, so compare using the
// second that contains the current instant instead of rejecting the clock.
const epochSeconds = (now) => (typeof now === 'number' && Number.isFinite(now) ? Math.floor(now) : now)
const references = new WeakMap()
const otherIntervals = new WeakMap()
const eventsByTime = new WeakMap()

// Cache only the table references. Offline extensions still depend on now.
function timedEvents(tables, id) {
    let index = eventsByTime.get(tables)
    if (!index) {
        index = new Map()
        for (const event of tables.get('game_events')) {
            if (!event.timelimit) continue
            if (!index.has(event.timelimit)) index.set(event.timelimit, [])
            index.get(event.timelimit).push(event)
        }
        eventsByTime.set(tables, index)
    }
    return index.get(id)
}

export function conditionTimeRule(tables, tokens) {
    return (
        tokens.length === 2 &&
        tokens[0] === 16075 &&
        positive(tokens[1]) &&
        tables.find('common_condition', 16075)?.name === 'PlayerInTimelimit'
    )
}

function referencedIds(tables) {
    if (references.has(tables)) return references.get(tables)
    const ids = new Set()
    for (const [name, field] of [
        ['battle_pass_task', 'showCondition'],
        ['journey_task', 'unlockCondition'],
        ['journey_tab', 'unlockCondition'],
    ])
        for (const row of tables.get(name))
            for (const token of String(row[field] ?? '').split('|')) {
                const parts = token.split('#').map(Number)
                if (parts[0] !== 16075) continue
                ensure(
                    conditionTimeRule(tables, parts),
                    'Time condition configuration is malformed',
                    ErrorCode.GameConfig,
                )
                ids.add(parts[1])
            }
    references.set(tables, ids)
    return ids
}

export function conditionTimeWindow(tables, id, now) {
    now = epochSeconds(now)
    ensure(positive(id) && uint(now), 'Time condition identity or clock is malformed', ErrorCode.GameConfig)
    // Match the exact activity interval published by CommonTimeConf, including
    // the existing approved offline extension. Never alias one time ID to another.
    const events = timedEvents(tables, id)
    if (events) {
        const intervals = new Map()
        for (const event of events) {
            const window = activityWindow(tables, event, now)
            mergeCommonTime(intervals, { time_id: id, start_time: window.start_time, end_time: window.end_time })
        }
        return intervals.get(id)
    }
    const row = staticTimeRow(tables, id)
    if (row)
        return { time_id: id, start_time: String(configTime(row.startTime)), end_time: String(configTime(row.endTime)) }
    if (!otherIntervals.has(tables)) {
        const rows = new Map()
        for (const row of [...shopTimeDefinitions(tables), ...mallCommonTimeDefinitions(tables)])
            mergeCommonTime(rows, row)
        // Only use a verified task calendar when the original gate still
        // references it. The parent activity may use a different time ID.
        for (const { timeId, taskId } of policy.observedTaskWindows ?? []) {
            if (rows.has(timeId)) continue
            const task = tables.find('battle_pass_task', taskId)
            if (task?.showCondition !== `16075#${timeId}` || !task.showTime || !task.endTime) continue
            const start = configTime(task.showTime),
                end = configTime(task.endTime)
            ensure(start < end, 'Invalid battle pass task interval', ErrorCode.BattlePassConfInvalid)
            mergeCommonTime(rows, { time_id: timeId, start_time: start, end_time: end })
        }
        otherIntervals.set(tables, rows)
    }
    if (otherIntervals.get(tables).has(id)) return otherIntervals.get(tables).get(id)
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.strategy === 'existing-offline-missing-time-policy' &&
            Array.isArray(policy.approvedMissingTimeIds) &&
            policy.approvedMissingTimeIds.every(positive) &&
            new Set(policy.approvedMissingTimeIds).size === policy.approvedMissingTimeIds.length,
        'Local missing-time policy is malformed',
        ErrorCode.GameConfig,
    )
    if (!referencedIds(tables).has(id) || !policy.approvedMissingTimeIds.includes(id)) return null
    const end = configTime(activityPolicy.missingTimeEndTime)
    ensure(positive(end), 'Local missing-time end is unavailable', ErrorCode.GameConfig)
    return { time_id: id, start_time: '0', end_time: String(end) }
}

export function conditionTimeValue(tables, id, now) {
    if (now === undefined) return false
    now = epochSeconds(now)
    const row = conditionTimeWindow(tables, id, now)
    return !!row && BigInt(now) >= BigInt(row.start_time) && BigInt(now) <= BigInt(row.end_time)
}

export function conditionCommonTimes(tables, now) {
    const result = []
    for (const id of referencedIds(tables)) {
        const row = conditionTimeWindow(tables, id, now)
        if (row) result.push(row)
    }
    return result
}
