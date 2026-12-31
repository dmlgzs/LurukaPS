import policy from '../configs/activity-repeat-clear-policy.json' with { type: 'json' }
import { repeatClearActivityLevels, repeatClearRevision } from './repeat-event-progress.js'
import { activityWindow } from './activity-access.js'
import { readDraftField } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const positive = (v) => uint(v) && v > 0
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const warned = new Set()
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.officiallyVerified === false &&
        policy.condition === 81000 &&
        policy.zeroSelector === 'sum-current-parent-configured-single-normal-level-victories' &&
        policy.window === 'parent-activity-and-start-time' &&
        policy.source === 'existing-validated-recordRepeatClear-tuple-and-revision' &&
        policy.history === 'new-victories-only-no-old-win-count-backfill',
    'Invalid activity repeat clear policy',
    ErrorCode.GameConfig,
)
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(
        '[activity-repeat-clear] ' + JSON.stringify({ reason, action: 'preserve-unverifiable-statistic-no-backfill' }),
    )
}
function ledger(state) {
    const value = readDraftField(state, 'repeatActivityClearProgress')
    if (value === undefined) return { version: 1, owner_id: state.player.basic_info.id, periods: {} }
    if (
        !object(value) ||
        value.version !== 1 ||
        value.owner_id !== state.player.basic_info.id ||
        !object(value.periods)
    ) {
        diagnose('invalid-activity-clear-ledger')
        return null
    }
    return value
}
function windowFor(tables, eventId, now) {
    if (!repeatClearActivityLevels(tables, eventId)) return null
    const event = tables.find('game_events', eventId),
        window = activityWindow(tables, event, now)
    ensure(
        uint(window.start_time) && uint(window.end_time) && window.start_time <= window.end_time,
        'Invalid activity repeat clear window',
        ErrorCode.GameConfig,
    )
    return window
}
function period(state, saved, eventId, start) {
    if (saved === undefined) return { event_id: eventId, start_time: start, last_source_revision: 0, counts: {} }
    if (
        !object(saved) ||
        saved.event_id !== eventId ||
        saved.start_time !== start ||
        !uint(saved.last_source_revision) ||
        saved.last_source_revision > repeatClearRevision(state) ||
        !uint(saved.captured_total ?? 0) ||
        !object(saved.counts) ||
        Object.entries(saved.counts).some(
            ([key, value]) => !positive(Number(key)) || String(Number(key)) !== key || !uint(value),
        )
    ) {
        diagnose('invalid-activity-clear-period')
        return null
    }
    return saved
}
export function activityRepeatClearRule(tables, tokens, eventId) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens[0] === 81000 &&
        tokens[1] === 0 &&
        tokens[2] === 0 &&
        positive(tokens[3]) &&
        positive(eventId) &&
        !!repeatClearActivityLevels(tables, eventId)
    )
}
export function activityRepeatClearValue(tables, state, tokens, eventId, now, facts = new Map()) {
    if (!activityRepeatClearRule(tables, tokens, eventId)) return null
    if (!uint(now)) return null
    const window = windowFor(tables, eventId, now)
    if (now < window.start_time || now > window.end_time) return 0
    const key = eventId + ':' + window.start_time,
        cache = 'activity-repeat-clear:' + key
    if (!facts.has(cache)) {
        const root = ledger(state),
            row = root && period(state, root.periods[key], eventId, window.start_time)
        let value = null
        if (row) {
            value = repeatClearActivityLevels(tables, eventId).reduce(
                (n, level) => n + (row.counts[level] ?? 0),
                row.captured_total ?? 0,
            )
            ensure(uint(value), 'Activity repeat clear count overflow', ErrorCode.GameConfig)
        }
        facts.set(cache, value)
    }
    const value = facts.get(cache)
    return value === null ? null : Math.min(tokens[3], value)
}
// Called only after the existing recordRepeatClear validated the actual fresh
// final-wave victory. Its monotonic revision is the source, not a second run log.
export function recordActivityRepeatClear(tables, state, tuple, run, now) {
    const levels = repeatClearActivityLevels(tables, tuple.event)
    if (tuple.mode !== 1 || !levels?.includes(tuple.level)) return false
    const window = windowFor(tables, tuple.event, now)
    if (now < window.start_time || now > window.end_time || run.battle_start_time < window.start_time) return false
    const root = ledger(state)
    if (!root) return false
    const key = tuple.event + ':' + window.start_time,
        old = period(state, root.periods[key], tuple.event, window.start_time)
    if (!old) return false
    const revision = repeatClearRevision(state)
    ensure(positive(revision), 'Repeat activity has no current clear source', ErrorCode.GameConfig)
    if (revision <= old.last_source_revision) return false
    const count = (old.counts[tuple.level] ?? 0) + 1
    ensure(uint(count), 'Repeat activity clear count overflow', ErrorCode.GameConfig)
    state.repeatActivityClearProgress = {
        ...root,
        periods: {
            ...root.periods,
            [key]: {
                ...old,
                last_source_revision: revision,
                counts: { ...old.counts, [tuple.level]: count },
            },
        },
    }
    return true
}
