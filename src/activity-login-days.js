import { finishConditionLeaves } from './finish-condition-engine.js'
import { parseFinishCondition } from './finish-condition-parser.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { loginDayCalendar, loginDayFacts } from './login-day-progress.js'
import policy from '../configs/login-day-progress-policy.json' with { type: 'json' }
import { readDraftField } from './dirty-rows.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    warnings = new WeakMap(),
    day = (time, source) => Math.floor((time + (source.timezoneHours - source.resetHour) * 3600) / 86400),
    key = (source) => [source.timeId, source.start, source.end, source.resetHour, source.timezoneHours].join(':')

function warn(catalog, state, reason, activityId) {
    let messages = warnings.get(catalog)
    if (!messages) warnings.set(catalog, (messages = new Set()))
    const tag = [state.player?.basic_info?.id, activityId, reason].join(':')
    if (messages.has(tag)) return
    messages.add(tag)
    if (messages.size > 256) messages.delete(messages.values().next().value)
    console.warn(
        '[activity-login-days]',
        JSON.stringify({ account: state.player?.basic_info?.id, activityId, reason, action: 'preserve-no-backfill' }),
    )
}

function model(catalog, activityId, tokens, now) {
    const row = catalog.rows.find((row) => row.id === activityId),
        local = policy.limitedActivityProgress
    if (
        !local ||
        local.condition !== 16083 ||
        local.window !== 'existing-activityWindow' ||
        local.calendar !== 'existing-main-entry-business-day' ||
        local.eligibility !== 'time-window-counting-independent-of-activity-ui-unlock' ||
        local.history !== 'no-backfill'
    )
        return { error: 'Unsupported limited-login policy', code: ErrorCode.FunctionClosed }
    if (!row || row.type !== 350 || row.loopType !== 0)
        return { error: 'Limited-login activity model is not supported', code: ErrorCode.FunctionClosed }
    if (
        catalog.external.find('common_condition', 16083)?.name !== 'PlayerLoginInTimelimtCum' ||
        tokens.length !== 3 ||
        tokens[0] !== 16083 ||
        !positive(tokens[1]) ||
        !positive(tokens[2]) ||
        tokens[1] !== row.timelimit
    )
        return { error: 'Invalid limited-login condition source', code: ErrorCode.GameConfig }
    const selected = catalog.conditionRewardRows
        ? catalog.conditionRewardRows(tokens, row.id)[0]
        : catalog.rewards.find(
              (reward) =>
                  reward.groupId === row.id &&
                  finishConditionLeaves(reward.finishCondition).some(
                      (t) => t.length === tokens.length && t.every((v, i) => v === tokens[i]),
                  ),
          )
    if (!selected || (parseFinishCondition(selected.finishCondition)?.type === 'leaf' && selected.para !== 1))
        return { error: 'Limited-login reward predicate is not supported', code: ErrorCode.FunctionClosed }
    const { hour, timezoneHours } = loginDayCalendar(catalog.external),
        window = catalog.window(row, now),
        // Days are kept under this source. An end moved in the panel must not
        // start the count again, so the source keeps the default end.
        end = catalog.tableWindow(row, now).end_time,
        source = { timeId: tokens[1], start: window.start_time, end, resetHour: hour, timezoneHours }
    if (
        ![source.start, source.end, now].every((value) => Number.isSafeInteger(value) && value >= 0) ||
        (source.end !== 0 && source.end < source.start)
    )
        return { error: 'Invalid limited-login effective window', code: ErrorCode.GameConfig }
    return {
        source,
        until: source.end && Math.max(source.end, window.end_time),
        active: now >= source.start && (!window.end_time || now <= window.end_time),
    }
}

function ledger(state, borrow = false) {
    const saved = borrow ? readDraftField(state, 'activityLoginDays') : state.activityLoginDays
    if (saved === undefined) return { data: { version: 1, windows: {} } }
    if (!object(saved) || !positive(saved.version))
        return { error: 'Malformed limited-login ledger', code: ErrorCode.GameConfig }
    if (saved.version !== 1)
        return { error: 'Limited-login ledger version is unsupported', code: ErrorCode.FunctionClosed }
    if (!object(saved.windows)) return { error: 'Malformed limited-login ledger', code: ErrorCode.GameConfig }
    return { data: saved }
}

function entryValid(entry, { source, until }) {
    return (
        object(entry) &&
        object(entry.source) &&
        key(entry.source) === key(source) &&
        Object.keys(source).every((field) => entry.source[field] === source[field]) &&
        [entry.firstDay, entry.lastDay].every(uint) &&
        positive(entry.count) &&
        Number.isSafeInteger(entry.firstTime) &&
        Number.isSafeInteger(entry.lastTime) &&
        entry.firstTime >= source.start &&
        entry.lastTime >= entry.firstTime &&
        (!until || entry.lastTime <= until) &&
        entry.firstDay === day(entry.firstTime, source) &&
        entry.lastDay === day(entry.lastTime, source) &&
        entry.lastDay >= entry.firstDay &&
        entry.count <= entry.lastDay - entry.firstDay + 1
    )
}

const sourceLists = new WeakMap()
function loginSources(catalog) {
    let sources = sourceLists.get(catalog)
    if (!sources) {
        const activities = new Set(catalog.rows.filter((row) => row.type === 350).map((row) => row.id))
        sources = []
        for (const reward of catalog.rewards) {
            if (!activities.has(reward.groupId)) continue
            for (const tokens of finishConditionLeaves(reward.finishCondition))
                if (tokens[0] === 16083) sources.push({ activityId: reward.groupId, tokens })
        }
        sourceLists.set(catalog, sources)
    }
    return sources
}

// For the panel: the count in the current window and the most days it can hold,
// or null while the window is closed.
export function activityLoginDayRange(catalog, state, activityId, now) {
    const source = loginSources(catalog).find((entry) => entry.activityId === activityId)
    if (!source) return null
    const current = model(catalog, activityId, source.tokens, now)
    if (current.error || !current.active) return null
    return {
        count: activityLoginDayValue(catalog, state, source.tokens, activityId, now) ?? 0,
        maximum: day(now, current.source) - day(current.source.start, current.source) + 1,
        source: current.source,
    }
}
export function setActivityLoginDays(catalog, state, activityId, count, now) {
    const { source, maximum } = activityLoginDayRange(catalog, state, activityId, now),
        { data } = ledger(state),
        windows = { ...data?.windows }
    ensure(data && uint(count) && count <= maximum, 'Invalid limited-login correction', ErrorCode.InvalidArgument)
    const lastDay = day(now, source)
    if (!count) delete windows[key(source)]
    else
        windows[key(source)] = {
            source,
            firstDay: lastDay - count + 1,
            lastDay,
            firstTime: Math.max(source.start, now - (count - 1) * 86400),
            lastTime: now,
            count,
        }
    state.activityLoginDays = { ...data, windows }
}

// Only the successful5001 transaction calls this; snapshots,5009 and online
// midnight ticks cannot create facts. Count the time window even before its UI
// unlock:16083 names a time ID, while the activity's unlock gates claiming.
export function recordActivityLoginDays(catalog, state, now) {
    const saved = ledger(state)
    if (saved.error) {
        warn(catalog, state, saved.error)
        return false
    }
    const calendar = loginDayCalendar(catalog.external),
        general = loginDayFacts(catalog.external, state),
        currentDay = day(now, { resetHour: calendar.hour, timezoneHours: calendar.timezoneHours })
    if (general.totalDays && (general.resetHour !== calendar.hour || currentDay < general.lastDay)) {
        warn(catalog, state, 'Calendar changed or login clock moved backwards')
        return false
    }
    const windows = { ...saved.data.windows }
    let changed = false
    for (const { activityId, tokens } of loginSources(catalog)) {
        const current = model(catalog, activityId, tokens, now)
        if (current.error) {
            warn(catalog, state, current.error, activityId)
            continue
        }
        if (!current.active) continue
        const sourceKey = key(current.source),
            old = windows[sourceKey]
        if (old !== undefined && !entryValid(old, current)) {
            warn(catalog, state, 'Malformed scoped limited-login facts', activityId)
            continue
        }
        if (old && (now < old.lastTime || currentDay <= old.lastDay)) continue
        const count = (old?.count ?? 0) + 1
        ensure(positive(count) && uint(currentDay), 'Limited-login counter overflow', ErrorCode.GameConfig)
        windows[sourceKey] = {
            source: current.source,
            firstDay: old?.firstDay ?? currentDay,
            lastDay: currentDay,
            firstTime: old?.firstTime ?? now,
            lastTime: now,
            count,
        }
        changed = true
    }
    if (changed) state.activityLoginDays = { ...saved.data, windows }
    return changed
}

export function activityLoginDayValue(catalog, state, tokens, activityId, now, strict = false) {
    if (now === undefined) return null
    const current = model(catalog, activityId, tokens, now),
        saved = ledger(state, true)
    const issue = current.error ? current : saved.error ? saved : null
    if (issue) {
        if (strict) ensure(false, issue.error, issue.code)
        warn(catalog, state, issue.error, activityId)
        return null
    }
    if (!current.active) return 0
    const entry = saved.data.windows[key(current.source)]
    if (entry === undefined) return 0
    if (!entryValid(entry, current)) {
        if (strict) ensure(false, 'Malformed scoped limited-login facts', ErrorCode.GameConfig)
        warn(catalog, state, 'Malformed scoped limited-login facts', activityId)
        return null
    }
    return entry.count
}
