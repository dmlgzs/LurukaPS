import fs from 'node:fs'
import { configTime, staticTimeRow } from './time-definitions.js'
import { openingSetting } from './opening-settings.js'
import { taskNodeCompleted } from './tasks.js'
import { worldMapUnlocked } from './world-map-unlocks.js'
import { battlePassAbyssValue } from './battle-pass-abyss.js'
import { homeCondition } from './home-grid.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './query-draft.js'
import { preparedSystemAccess } from './system-access.js'

const policy = JSON.parse(fs.readFileSync(new URL('../configs/activity-policy.json', import.meta.url)))
export const ACTIVITY_SYSTEM_ID = 34

// Shared with condition 32005. These windows retain the user's explicit offline
// scheduling policy; they are not recovered official server calendar values.
export function activityTableWindow(tables, row, now) {
    const limit = staticTimeRow(tables, row.timelimit)
    const start = limit ? configTime(limit.startTime) : 0
    let end = limit ? configTime(limit.endTime) : configTime(policy.missingTimeEndTime)
    if (end && end < now) end = configTime(policy.expiredEndTime)
    return { activity_id: row.id, start_time: start, end_time: end }
}

// The tables mark these cards "永久活动"; the client shows no end for them.
export const activityPermanent = (row) => row.endShowType === 2

// The window in force: the one above unless the panel sets this activity.
export function activityWindow(tables, row, now) {
    const window = activityTableWindow(tables, row, now),
        setting = openingSetting(tables, 'activity', row.id)
    if (!setting) return window
    // Permanent activities can be switched off but follow no times of their own.
    const { starts_at, ends_at } = activityPermanent(row) ? {} : setting
    const start_time = starts_at || window.start_time
    if (setting.enabled) return { ...window, start_time, end_time: ends_at || window.end_time }
    // Switched off reads as already ended. The client has no other way to close
    // and later reopen a card: del_activitys lasts until the next login. The
    // start stays, because progress of several activities is kept under it.
    return start_time < now
        ? { ...window, start_time, end_time: Math.max(1, start_time) }
        : { ...window, start_time: 0, end_time: 1 }
}

// The 1.1 UI reads conditionS even where the legacy display expression differs.
export const activityCondition = (row) => row.conditionS ?? row.condition

export function activityConditionUnlocked(condition, state, tables) {
    return String(condition || '')
        .split('|')
        .filter(Boolean)
        .every((text) => {
            const [kind, a, b, ...extra] = text.split('#').map(Number)
            if (kind === 2554)
                return !extra.length && b !== undefined && !text.endsWith('#') && worldMapUnlocked(tables, state, a, b)
            // The activity prerequisite uses a permanent level, never a prior rotation.
            if (kind === 13111)
                return (
                    b === undefined &&
                    [1, 2].includes(tables?.find('abbys_level', a)?.mode) &&
                    battlePassAbyssValue(tables, state, a) === 1
                )
            if (kind === 2004) return state.player.basic_info.lv >= a
            if (kind === 2007)
                return (readDraftField(state, 'taskRecords') ?? []).some((r) => r.task_id === a && r.count > 0)
            if (kind === 12045) return taskNodeCompleted(state, a, b)
            return false
        })
}

export function activitySystemUnlocked(tables, state) {
    const system = tables.find('system_unlock', ACTIVITY_SYSTEM_ID)
    ensure(system, 'Activity system unlock configuration unavailable', ErrorCode.GameConfig)
    const prepared = preparedSystemAccess(tables, state, system.id)
    return prepared === undefined ? homeCondition(system.unlockCondi, state) : prepared
}

export function activityUnlocked(row, state, tables, systemGate) {
    if (!(systemGate ? systemGate() : activitySystemUnlocked(tables, state))) return false
    const quick = readDraftField(state, 'activities')?.[row.id]?.quick_unlock_status
    ensure(
        quick === undefined || quick === 0 || quick === 1,
        'Invalid saved activity quick unlock status',
        ErrorCode.GameConfig,
    )
    return quick === 1 || activityConditionUnlocked(activityCondition(row), state, tables)
}

// GameEventData.IsValid (current IL0601b946) checks unlock and time;
// IsGuideTaskFinished is a separate gate and must not replace this condition.
export function activityValid(tables, row, state, now, systemGate) {
    if (!row) return false
    // OnSocket_10400 creates the event store solely from published confs. An
    // unavailable guide is omitted there, so ActivityOpenCond.TryGet also fails.
    if (activityGuideIssues(tables, row).length) return false
    const window = activityWindow(tables, row, now)
    return now >= window.start_time && now <= window.end_time && activityUnlocked(row, state, tables, systemGate)
}

export function cultivationGuideDungeon(tables, groupId) {
    ensure(
        Number.isSafeInteger(groupId) && groupId > 0,
        'Invalid cultivation guide dungeon group',
        ErrorCode.GameConfig,
    )
    // Current ModuleGameEvent_Scenario060167a1 calls CreateDungeon(group, 1).
    // DungeonManager0602bfe8 sends CSCampaignStart.groupId/difficulty, not a row ID.
    const rows = tables.get('dungeon').filter((row) => row.groupId === groupId && row.dungeonGroupOrder === 1)
    ensure(rows.length <= 1, 'Ambiguous cultivation guide dungeon group', ErrorCode.GameConfig)
    const row = rows[0]
    ensure(
        !row || (Number.isSafeInteger(row.id) && row.id > 0),
        'Invalid cultivation guide dungeon identity',
        ErrorCode.GameConfig,
    )
    return row
}

// A graph asset alone is not a task definition. The client also dereferences
// TDTask and TDGameEventsCul.taskDungeon for the cultivation guide entry.
export function activityGuideIssues(tables, row) {
    if (!row.guideTaskId) return []
    const issues = []
    if (!tables.find('task', row.guideTaskId)) issues.push({ table: 'task', id: row.guideTaskId })
    if (row.type === 60) {
        const config = tables.get('game_events_cul').find((x) => x.Id === row.systemId)
        if (!config) issues.push({ table: 'game_events_cul', id: row.systemId })
        else if (config.taskDungeon && !cultivationGuideDungeon(tables, config.taskDungeon))
            issues.push({ table: 'dungeon', group_id: config.taskDungeon, difficulty: 1 })
    }
    return issues
}
