import { readDraftField } from './dirty-rows.js'
import { ActivityCatalog } from './activities.js'
import { disabledFormationHeroCount } from './entrust-challenge-goals.js'
import { campaignElapsedMillis } from './material-campaign-clock.js'
import policy from '../configs/repeat-event-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { repeatStarTrustedCount, repeatStarWireRecord, sealRepeatStarProgress } from './repeat-star-progress.js'
const taskCatalogues = new WeakMap()

export function repeatEventTables(external) {
    return external
}
export function repeatDungeon(tables, dungeonId) {
    const current = repeatEventTables(tables)
    const level = current
        .get('repeat_event_level')
        .find((row) => row.normalDungeonId === dungeonId || row.hardDungeonId === dungeonId)
    if (!level) return null
    const dungeon = current.find('dungeon', dungeonId)
    ensure(dungeon, 'Repeat dungeon configuration unavailable', ErrorCode.DungeonConfNotExist)
    return { level, dungeon, tables: current }
}
// The client displays one daily balance for the event. Each mode already
// stores its actual bonus shares and their server timestamp, including on
// older saves. Combine only same-day shares; no new migration or login writes.
export function repeatExtraRewardData(state, calendar, now, eventId) {
    if (!calendar || now === undefined) return undefined
    const repeat = readDraftField(state, 'repeatEvent')
    const levels = repeat?.levels
    if (!levels) return undefined
    const events = calendar.tables?.get('repeat_event_activity')
    // Only one event fits the sync field. Prefer the run on entry and
    // use the unique configured event on login outside the dungeon.
    const id =
        eventId ??
        readDraftField(state, 'entrust')?.run?.repeat_event?.activity ??
        (events?.length === 1 ? events[0].gameEventsId : undefined)
    if (!id) return undefined
    const day = calendar.day(now)
    const opening = repeat.events?.[id]?.capturedExtra
    let daily_count = 0,
        last_time = 0
    if (opening && calendar.day(opening.last_time) === day) {
        ensure(
            Number.isSafeInteger(opening.daily_count) &&
                opening.daily_count > 0 &&
                opening.daily_count <= 0xffffffff &&
                Number.isSafeInteger(opening.last_time) &&
                opening.last_time > 0,
            'Invalid imported repeat bonus balance',
            ErrorCode.GameConfig,
        )
        daily_count = opening.daily_count
        last_time = opening.last_time
    }
    for (const level of Object.values(levels)) {
        if (level.event_id !== id) continue
        for (const mode of level.mode_save_data) {
            const time = mode.bonus_reward_fetch_time
            if (!time || calendar.day(time) !== day) continue
            const shares = mode.bonus_reward_daily_count ?? 0
            ensure(
                Number.isSafeInteger(shares) && shares >= 0 && daily_count + shares <= 0xffffffff,
                'Invalid repeat bonus share count',
                ErrorCode.GameConfig,
            )
            daily_count += shares
            if (shares) last_time = Math.max(last_time, time)
        }
    }
    return { event_id: id, daily_count, last_time }
}
// 10500 and 10501 overwrite the same client fightNum. Never restore
// yesterday's count or interpret legacy chest shares as wins.
export function repeatLevelSnapshot(state, record, calendar, day) {
    const { victoryDay, public_data, mode_save_data, ...identity } = record
    const daily_count = day !== undefined && victoryDay === day ? (public_data?.daily_count ?? 0) : 0
    return {
        ...identity,
        public_data: { ...public_data, daily_count },
        mode_save_data: mode_save_data.map((mode) =>
            repeatStarWireRecord(
                state,
                record.event_id,
                record.level_id,
                day !== undefined &&
                    mode.bonus_reward_fetch_time !== undefined &&
                    calendar.day(mode.bonus_reward_fetch_time) !== day
                    ? { ...mode, bonus_reward_daily_count: 0 }
                    : mode,
            ),
        ),
    }
}
export function repeatSnapshot(state, calendar, now) {
    const extra = repeatExtraRewardData(state, calendar, now)
    const day = calendar && now !== undefined ? calendar.day(now) : undefined
    return {
        ...(extra ? { extra_reward_data: extra } : {}),
        finished_level_data: Object.values(state.repeatEvent?.levels ?? {}).map((record) =>
            repeatLevelSnapshot(state, record, calendar, day),
        ),
    }
}
export function repeatModeRecord(state, eventId, levelId, mode) {
    return state.repeatEvent?.levels?.[eventId + ':' + levelId]?.mode_save_data?.find((row) => row.mode === mode)
}
export function repeatEntryPlan(c, request) {
    const tables = repeatEventTables(c.tables),
        { activity, chapter, level, mode } = request
    const activityRow = tables.get('repeat_event_activity').find((row) => row.gameEventsId === activity)
    ensure(activityRow, 'Repeat activity configuration unavailable', ErrorCode.RepeatEventLevelInvalidActivityConf)
    const event = c.activityCatalog.rows.find((row) => row.id === activity)
    ensure(event?.type === 100, 'Repeat event configuration unavailable', ErrorCode.RepeatEventLevelInvalidEventConf)
    const window = c.activityCatalog.window(event, c.now)
    ensure(
        c.now >= window.start_time && c.now <= window.end_time,
        'Repeat event is outside its schedule',
        ErrorCode.RepeatEventLevelInvalidEventTimeLimit,
    )
    ensure(c.activityCatalog.unlocked(event, c.state), 'Repeat event is locked', ErrorCode.RepeatEventLevelLocked)
    const chapterRow = tables.find('repeat_event_chapter', chapter)
    ensure(
        chapterRow?.group === activityRow.chapterGroup,
        'Repeat chapter configuration unavailable',
        ErrorCode.RepeatEventLevelInvalidChapterConf,
    )
    const levelRow = tables.find('repeat_event_level', level)
    ensure(
        levelRow?.group === chapterRow.levelGroup,
        'Repeat level configuration unavailable',
        ErrorCode.RepeatEventLevelInvalidLevelConf,
    )
    ensure(mode === 1 || mode === 2, 'Invalid repeat event mode', ErrorCode.RepeatEventLevelInvalidMode)
    ensure(mode !== 2 || levelRow.isHardOpen === 1, 'Repeat hard mode is disabled', ErrorCode.RepeatEventLevelDisabled)
    const previous = (row) => {
        if (!row.preLevel || !row.preLevelDiff) return true
        const saved = repeatModeRecord(c.state, activity, row.preLevel, row.preLevelDiff)
        // Validate typed integrity before either branch. Entry preserves any
        // legacy positive unlock while also accepting a new typed improvement.
        const trusted = repeatStarTrustedCount(saved)
        return (trusted ?? 0) > 0 || (saved?.star_count ?? 0) > 0
    }
    ensure(
        previous(chapterRow) && previous(levelRow),
        'Previous repeat level is incomplete',
        ErrorCode.RepeatEventLevelLocked,
    )
    const dungeonId = mode === 1 ? levelRow.normalDungeonId : levelRow.hardDungeonId
    ensure(
        Number.isSafeInteger(dungeonId) && dungeonId > 0,
        'Repeat dungeon configuration unavailable',
        ErrorCode.RepeatEventLevelInvalidMode,
    )
    return { dungeonId, activity, chapter, level, mode }
}

// GetChapterNextLevelId walks the table's chapter list in order. The
// settlement's "next" action sends 10502 without a preceding quit.
export function isNextRepeatLevel(tables, run, plan) {
    const from = run.repeat_event
    if (!from || from.activity !== plan.activity || from.chapter !== plan.chapter) return false
    const chapter = tables.find('repeat_event_chapter', plan.chapter)
    let previous
    for (const row of tables.get('repeat_event_level')) {
        if (row.group !== chapter.levelGroup) continue
        if (row.id === plan.level) {
            if (previous?.id !== from.level || ![1, 2].includes(from.mode)) return false
            const source = from.mode === 1 ? previous.normalDungeonId : previous.hardDungeonId
            return source > 0 && run.dungeon_id === source && run.entrust_id === source
        }
        previous = row
    }
    return false
}
export function recordRepeatVictory(tables, state, run, { freshRepeatVictory = false, repeatDay } = {}) {
    const route = repeatDungeon(tables, run.dungeon_id),
        data = run.repeat_event
    ensure(
        route && data?.level === route.level.id,
        'Repeat run configuration mismatch',
        ErrorCode.RepeatEventLevelInvalidLevelConf,
    )
    // Compare before rounding. The client's pass_time field is whole
    // seconds, but crossing the challenge deadline by 1 ms loses the star.
    const elapsedMs = campaignElapsedMillis(run)
    const elapsed = Math.floor(elapsedMs / 1000)
    const conditions = String(route.dungeon.challenge || '')
        .split('|')
        .filter(Boolean)
    if (freshRepeatVictory && conditions.some((condition) => condition.startsWith('60010#')))
        run.squad_disabled_count = disabledFormationHeroCount(state)
    let mask = 0
    conditions.forEach((condition, index) => {
        const parts = condition.split('#').map(Number),
            [kind, a, b] = parts
        const met =
            kind === 3006 && parts.length === 2
                ? elapsedMs <= a * 1000
                : kind === 60007 && parts.length === 3 && a === 0 && run.hero_deaths !== undefined
                  ? run.hero_deaths < b
                  : kind === 60010 && run.squad_disabled_count !== undefined
                    ? run.squad_disabled_count <= a
                    : false
        if (met) mask |= 1 << index
    })
    run.star_mask = mask
    run.star = conditions.reduce((n, _, index) => n + ((mask >>> index) & 1), 0)
    const ledger = (state.repeatEvent = { ...state.repeatEvent, levels: { ...state.repeatEvent?.levels } })
    const key = data.activity + ':' + data.level,
        old = ledger.levels[key]
    const modes = structuredClone(old?.mode_save_data ?? []),
        previous = modes.find((row) => row.mode === data.mode)
    const next = {
        ...previous,
        mode: data.mode,
        star_count: Math.max(run.star, previous?.star_count ?? 0),
        pass_time:
            previous?.win_count && Number.isSafeInteger(previous.pass_time)
                ? Math.min(elapsed, previous.pass_time)
                : elapsed,
        win_count: (previous?.win_count ?? 0) + 1,
    }
    const progress = sealRepeatStarProgress(route.tables, state, run, previous, freshRepeatVictory)
    if (progress !== undefined) next.star_progress = progress
    // Unversioned data may have been a scalar or a wire mask. Preserve its exact
    // original field; only typed v1 data can affect the outgoing star mask.
    if (previous?.star_count !== undefined) next.star_count = previous.star_count
    else if (progress?.version === 1) next.star_count = progress.best_mask
    ensure(
        Number.isSafeInteger(next.win_count) && next.win_count <= 0xffffffff,
        'Repeat clear counter overflow',
        ErrorCode.GameConfig,
    )
    const record = (ledger.levels[key] = {
        event_id: data.activity,
        level_id: data.level,
        mode_save_data: [...modes.filter((row) => row.mode !== data.mode), next],
        public_data: { ...old?.public_data },
        ...(old?.victoryDay !== undefined ? { victoryDay: old.victoryDay } : {}),
    })
    if (freshRepeatVictory && repeatDay !== undefined) {
        const count = old?.victoryDay === repeatDay ? old.public_data?.daily_count : 0
        ensure(
            policy.dailyChallenge?.count === 'fresh-victory-once-per-level-run' &&
                Number.isSafeInteger(repeatDay) &&
                Number.isSafeInteger(count) &&
                count >= 0 &&
                count < 0xffffffff,
            'Invalid repeat daily victory counter',
            ErrorCode.GameConfig,
        )
        record.victoryDay = repeatDay
        record.public_data.daily_count = count + 1
    }
}

function repeatTaskRows(tables, eventId, catalog) {
    const current = repeatEventTables(tables)
    const activity = current.get('repeat_event_activity').find((row) => row.gameEventsId === eventId)
    ensure(activity, 'Repeat task activity configuration unavailable', ErrorCode.RepeatEventLevelInvalidActivityConf)
    // Current GameActReDungeonStore.IsHaveTaskReward selects this shared
    // table by event ID; the retained taskGroup field is not its task source.
    return (
        catalog?.rewardsByGroup.get(eventId) ??
        current.get('game_events_reward').filter((row) => row.groupId === eventId)
    )
}
export function repeatTaskSnapshot(tables, state, catalog, now) {
    const finished_task_data = [],
        current = repeatEventTables(tables),
        facts = new Map()
    if (!catalog) {
        if (!taskCatalogues.has(tables)) taskCatalogues.set(tables, new ActivityCatalog(tables))
        catalog = taskCatalogues.get(tables)
    }
    for (const event of current.get('repeat_event_activity')) {
        const data = state.repeatEvent?.events?.[event.gameEventsId]
        for (const task of repeatTaskRows(tables, event.gameEventsId, catalog)) {
            const result = catalog.finishConditionResult(
                    task.finishCondition,
                    state,
                    event.gameEventsId,
                    undefined,
                    now,
                    false,
                    task.para,
                    facts,
                ),
                value = result.wireValue ?? 0
            ensure(
                Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
                'Invalid repeat dungeon clear receipt',
                ErrorCode.GameConfig,
            )
            const claimed =
                (data?.claimed_tasks?.includes(task.id) ?? false) ||
                (state.activities?.[event.gameEventsId]?.claims?.includes(task.id) ?? false)
            finished_task_data.push({
                event_id: event.gameEventsId,
                task_id: task.id,
                value,
                status: claimed ? 2 : result.complete === true ? 1 : 0,
            })
        }
    }
    return { finished_task_data }
}
// 11006 is the shared actual stamina-spend event. Count only its positive delta
// while this event is active, never a user's pre-existing aggregate at login.
export function observeRepeatStamina(c, before) {
    const delta = (readDraftField(c.state, 'noviceCounters')?.staminaSpent ?? 0) - before.stamina
    if (delta <= 0) return
    ensure(Number.isSafeInteger(delta), 'Invalid repeat stamina event', ErrorCode.GameConfig)
    let changed = false
    for (const event of repeatEventTables(c.tables).get('repeat_event_activity')) {
        const configured = c.activityCatalog.rows.find((row) => row.id === event.gameEventsId)
        if (!configured || !c.activityCatalog.active(configured, c.state, c.now)) continue
        const ledger = (c.state.repeatEvent = { ...c.state.repeatEvent, events: { ...c.state.repeatEvent?.events } })
        const old = ledger.events[event.gameEventsId],
            total = (old?.total_cost_stamina ?? 0) + delta
        ensure(
            Number.isSafeInteger(total) && total <= 0xffffffff,
            'Repeat stamina counter overflow',
            ErrorCode.GameConfig,
        )
        ledger.events[event.gameEventsId] = { ...old, total_cost_stamina: total }
        changed = true
    }
    if (changed)
        c.pushBefore('CSProtoRepeatEventTaskModify', repeatTaskSnapshot(c.tables, c.state, c.activityCatalog, c.now))
}
export function repeatClaimableTasks(c, requested) {
    ensure(
        Array.isArray(requested) &&
            requested.length <= 100 &&
            new Set(requested).size === requested.length &&
            requested.every((id) => Number.isSafeInteger(id) && id > 0),
        'Invalid repeat task selection',
        ErrorCode.RepeatEventLevelTaskConfigError,
    )
    const all = repeatTaskSnapshot(c.tables, c.state, c.activityCatalog, c.now).finished_task_data
    const active = all.filter((row) => {
        const event = c.activityCatalog.rows.find((event) => event.id === row.event_id)
        return event && c.activityCatalog.active(event, c.state, c.now)
    })
    const selected = requested.length
        ? requested.map((id) => {
              const found = active.filter((row) => row.task_id === id)
              ensure(
                  found.length === 1,
                  'Repeat task configuration unavailable',
                  ErrorCode.RepeatEventLevelTaskConfigError,
              )
              ensure(found[0].status !== 0, 'Repeat task is incomplete', ErrorCode.RepeatEventLevelTaskNotDone)
              return found[0]
          })
        : active.filter((row) => row.status === 1)
    return selected
        .filter((row) => row.status === 1)
        .map((row) => ({
            ...row,
            config: c.activityCatalog.rewardById.get(row.task_id),
        }))
}
