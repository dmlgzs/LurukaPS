import { isCrisisChallenge } from './crisis-kind.js'
import { readDraftField } from './dirty-rows.js'
import { recordCrisisTrigger } from './crisis-surprise.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from './finish-condition-service.js'
import { compilePeriodCounterSource, readPeriodCounterSource } from './period-counter-condition-source.js'
import { recordBattlePassProgress } from './battle-pass-tasks.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const catalogues = new WeakMap()
// 12072 is produced only by a validated, newly completed field chest claim.
// Generic Item(3), collection and puzzle-solved stages never supply this event.
// All preceding filters in the current table are wildcard zeroes.
export function activeCatalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const rows = tables.get('activity').map((row) => {
        const conditionProgram = compileCurrentFinishCondition(tables, row.finishCondition, {
            scope: 'daily',
            taskType: row.taskType,
            target: row.para,
            resolveScoped: compilePeriodCounterSource,
        })
        const tokens = conditionProgram.ast?.type === 'leaf' ? conditionProgram.ast.tokens : null
        const kind = tokens?.[0]
        ensure(
            [row.id, row.para, row.reward].every(Number.isSafeInteger) &&
                row.id > 0 &&
                row.para > 0 &&
                row.reward >= 0 &&
                [1, 2].includes(row.taskType),
            'Invalid active task configuration',
            ErrorCode.GameConfig,
        )
        ensure(conditionProgram.supported, 'Active task condition shape is not implemented', ErrorCode.FunctionClosed)
        ensure(
            (!tokens ||
                conditionProgram.leaves[0].sourceKey !== 'period-counter' ||
                conditionProgram.leaves[0].target === row.para) &&
                conditionProgram.leaves.every((leaf) => tables.find('common_condition', leaf.tokens[0])),
            'Active task condition target is inconsistent',
            ErrorCode.GameConfig,
        )
        ensure(!row.system, 'Active task system gate is not implemented', ErrorCode.FunctionClosed)
        return { ...row, kind, conditionProgram }
    })
    ensure(new Set(rows.map((r) => r.id)).size === rows.length, 'Duplicate active task IDs', ErrorCode.GameConfig)
    const hour = Number(tables.get('game').find((r) => r.title === 'DAILY_REFRESH_TIME')?.value)
    const weekday = Number(tables.get('game').find((r) => r.title === 'WEEKLY_REFRESH_TIME')?.value)
    ensure(
        Number.isInteger(hour) && hour >= 0 && hour < 24 && Number.isInteger(weekday) && weekday >= 1 && weekday <= 7,
        'Invalid activity refresh calendar',
        ErrorCode.GameConfig,
    )
    const caps = new Map([
        [1, new Map()],
        [2, new Map()],
    ])
    for (const row of rows)
        for (const leaf of row.conditionProgram.leaves) {
            if (leaf.sourceKey !== 'period-counter') continue
            const map = caps.get(row.taskType),
                kind = leaf.tokens[0]
            map.set(kind, Math.max(map.get(kind) ?? 0, leaf.target))
        }
    const data = { rows, byId: new Map(rows.map((r) => [r.id, r])), hour, weekday, caps }
    catalogues.set(tables, data)
    return data
}
function keys(data, now) {
    // Arena contexts retain millisecond precision; calendar buckets use whole
    // wall-clock seconds and must not reject otherwise valid battle events.
    ensure(
        Number.isFinite(now) && now >= 0 && now <= Number.MAX_SAFE_INTEGER,
        'Invalid activity server time',
        ErrorCode.GameConfig,
    )
    const day = Math.floor((Math.floor(now) + (8 - data.hour) * 3600) / 86400)
    return { day, week: Math.floor((day + 4 - data.weekday) / 7) }
}
// Both periods begin with a day. Counters do not depend on time otherwise; any
// other kind of condition might.
export function activePeriod(tables, now) {
    const data = activeCatalogue(tables)
    data.counted ??= data.rows.every((row) =>
        row.conditionProgram.leaves.every((leaf) => leaf.sourceKey === 'period-counter'),
    )
    return data.counted ? keys(data, now).day : now
}
const fresh = (key) => ({ key, counts: {}, claimed: [], rewardIds: [], active: 0, notices: [] })
export function activePeriodDue(tables, state, now) {
    const current = keys(activeCatalogue(tables), now)
    return state.dailyActive?.day?.key !== current.day || state.dailyActive?.week?.key !== current.week
}
// Validates the saved periods. They stay borrowed unless one has to be reset.
function currentPeriods(tables, state, now) {
    const key = keys(activeCatalogue(tables), now)
    let old = readDraftField(state, 'dailyActive') ?? {}
    ensure(
        typeof old === 'object' &&
            !Array.isArray(old) &&
            (old.resetTypes === undefined ||
                (Array.isArray(old.resetTypes) && old.resetTypes.every((n) => [1, 2].includes(n)))),
        'Invalid saved activity state',
        ErrorCode.GameConfig,
    )
    for (const name of ['day', 'week'])
        if (old[name]) {
            const p = old[name]
            ensure(
                Number.isSafeInteger(p.key) &&
                    p.counts &&
                    !Array.isArray(p.counts) &&
                    Object.values(p.counts).every((n) => Number.isSafeInteger(n) && n >= 0) &&
                    ['claimed', 'rewardIds', 'notices'].every(
                        (k) => Array.isArray(p[k]) && p[k].every(Number.isSafeInteger),
                    ) &&
                    Number.isSafeInteger(p.active) &&
                    p.active >= 0,
                'Invalid saved activity period',
                ErrorCode.GameConfig,
            )
        }
    if (old.day?.key === key.day && old.week?.key === key.week) return old
    old = state.dailyActive ?? {}
    return (state.dailyActive = {
        ...old,
        resetTypes: [
            ...new Set([
                ...(old.resetTypes ?? []),
                ...(old.day && old.day.key !== key.day ? [1] : []),
                ...(old.week && old.week.key !== key.week ? [2] : []),
            ]),
        ],
        day: old.day?.key === key.day ? old.day : fresh(key.day),
        week: old.week?.key === key.week ? old.week : { ...fresh(key.week), loginDays: [] },
    })
}
export function ensureActivePeriods(tables, state, now) {
    currentPeriods(tables, state, now)
    return state.dailyActive
}
export function recordActiveProgress(tables, state, kind, amount, now) {
    ensure(Number.isSafeInteger(amount) && amount > 0, 'Invalid active progress increment', ErrorCode.GameConfig)
    const data = activeCatalogue(tables),
        ledger = ensureActivePeriods(tables, state, now)
    recordBattlePassProgress(tables, state, kind, amount, now)
    let next = ledger
    // Keep the accepted kill/catch source across daily and weekly resets.
    // Historical period buckets overlap and cannot reconstruct this count.
    if (kind === 15014) {
        const previous = ledger.eliteDefeatsOrCaptures ?? 0
        ensure(Number.isSafeInteger(previous) && previous >= 0, 'Invalid elite progress', ErrorCode.GameConfig)
        next = { ...ledger, eliteDefeatsOrCaptures: Math.min(0xffffffff, previous + amount) }
    }
    for (const [name, type] of [
        ['day', 1],
        ['week', 2],
    ]) {
        const cap = data.caps.get(type).get(kind) ?? 0
        if (!cap) continue
        const old = ledger[name],
            count = Math.min(cap, (old.counts[kind] ?? 0) + amount)
        if (count === old.counts[kind]) continue
        next = { ...next, [name]: { ...old, counts: { ...old.counts, [kind]: count } } }
    }
    if (next === ledger) return false
    state.dailyActive = next
    return true
}
export function observeActiveSession(tables, state, now) {
    const ledger = currentPeriods(tables, state, now),
        days = ledger.week.loginDays ?? []
    ensure(
        Array.isArray(days) && days.every(Number.isSafeInteger) && days.length <= 7,
        'Invalid activity login days',
        ErrorCode.GameConfig,
    )
    if (days.includes(ledger.day.key)) return
    recordActiveProgress(tables, state, 12001, 1, now)
    state.dailyActive = {
        ...state.dailyActive,
        week: { ...state.dailyActive.week, loginDays: [...days, ledger.day.key] },
    }
}
export function activeTaskCondition(tables, state, row, period, now, facts = new Map()) {
    return evaluateCurrentFinishCondition(row.conditionProgram, {
        tables,
        state,
        now,
        facts,
        period,
        taskType: row.taskType,
        readScoped: readPeriodCounterSource,
    })
}
export function activeSnapshot(tables, state, now) {
    const data = activeCatalogue(tables),
        ledger = currentPeriods(tables, state, now),
        facts = new Map()
    return {
        group_infos: [1, 2].map((type) => {
            const period = ledger[type === 1 ? 'day' : 'week']
            return {
                task_type: type,
                active_value: period.active,
                reward_ids: [...period.rewardIds],
                task_infos: data.rows
                    .filter((r) => r.taskType === type)
                    .map((r) => {
                        const result = activeTaskCondition(tables, state, r, period, now, facts),
                            value = result.value ?? 0
                        return {
                            task_id: r.id,
                            task_value: value,
                            task_status: period.claimed.includes(r.id) ? 2 : result.complete === true ? 1 : 0,
                        }
                    }),
            }
        }),
    }
}
export function initialActiveSnapshot(tables, state, now, onComplete) {
    observeActiveSession(tables, state, now)
    const value = activeSnapshot(tables, state, now)
    const completed = commitActivitySnapshot(state, value, JSON.stringify(value))
    if (completed.length) onComplete?.({ task_infos: completed })
    return value
}
function commitActivitySnapshot(state, data, signature) {
    const ledger = { ...state.dailyActive, signature, resetTypes: [] }
    const completed = []
    for (const g of data.group_infos) {
        const name = g.task_type === 1 ? 'day' : 'week',
            old = ledger[name]
        const current = g.task_infos.filter((t) => t.task_status === 1 && !old.notices.includes(t.task_id))
        if (current.length) {
            completed.push(...current)
            ledger[name] = { ...old, notices: [...old.notices, ...current.map((t) => t.task_id)] }
        }
    }
    state.dailyActive = ledger
    return completed
}
export function notifyActive(c, { beforeSync } = {}) {
    const data = activeSnapshot(c.tables, c.state, c.now),
        signature = JSON.stringify(data)
    const saved = readDraftField(c.state, 'dailyActive'),
        resets = saved.resetTypes ?? []
    if (saved.signature === signature && !resets.length) {
        beforeSync?.()
        return
    }
    const completed = commitActivitySnapshot(c.state, data, signature)
    // The current Lua clears old chest flags only on active_value == 0.
    // A direct first claim after rollover can already be 20; clear then apply.
    if (resets.length)
        c.pushBefore('CSProtoDailyActiveInfoSync', {
            group_infos: resets.map((task_type) => ({ task_type, active_value: 0, reward_ids: [], task_infos: [] })),
        })
    if (completed.length) c.pushBefore('CSProtoActiveTaskComplete', { task_infos: completed })
    beforeSync?.()
    c.pushBefore('CSProtoDailyActiveInfoSync', data)
    return true
}
// Read two scalar authoritative ledgers; never clone/scan the whole bag per request.
export const activeCounterSample = (state) => ({
    captures: readDraftField(state, 'noviceCounters')?.captures ?? 0,
    stamina: readDraftField(state, 'noviceCounters')?.staminaSpent ?? 0,
})
export function observeActiveCounters(c, before) {
    const after = activeCounterSample(c.state)
    if (after.captures > before.captures) {
        recordActiveProgress(c.tables, c.state, 13109, after.captures - before.captures, c.now)
        recordCrisisTrigger(c, 13109, after.captures - before.captures)
    }
    if (after.stamina > before.stamina) {
        recordActiveProgress(c.tables, c.state, 11006, after.stamina - before.stamina, c.now)
        recordCrisisTrigger(c, 11006, after.stamina - before.stamina)
    }
}

// Call at an authoritative run completion, not on a client success flag or on
// each wave. Future weekly/crisis entry implementations can use the same hook.
export function recordActiveDungeonFinish(tables, state, dungeonId, now) {
    if (tables.get('dungeon_crisiscrusade').some((r) => r.dungeonId === dungeonId && isCrisisChallenge(r)))
        recordActiveProgress(tables, state, 15007, 1, now)
    if (tables.get('dungeon_weekly').some((r) => r.dungeonId === dungeonId))
        recordActiveProgress(tables, state, 15004, 1, now)
}
