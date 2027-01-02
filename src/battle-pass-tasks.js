import {
    materialClearRule,
    materialClearMatches,
    materialClearKey,
    materialClearPeriodValue,
} from './material-clear-progress.js'
import { taskNodeCompleted } from './tasks.js'
import { captureSpecificRule } from './capture-family-progress.js'
import { journeyAbyssStarsRule } from './journey-abyss-stars.js'
import abyssPolicy from '../configs/abyss-policy.json' with { type: 'json' }
import { compileCultCondition, currentCultEndingCount } from './cult-achievement-progress.js'
import { requestStateWrite } from './request-writes.js'
import { conditionTimeRule, conditionTimeValue } from './condition-time.js'
import { preparedSystemAccess } from './system-access.js'
import { repeatClearRule, repeatClearMatches, repeatClearKey, repeatClearPeriodValue } from './repeat-event-progress.js'
import { mainEntrustClearRule, mainEntrustClearKey, mainEntrustClearPeriodValue } from './main-entrust-progress.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './query-draft.js'
import { ensure } from './handlers/common.js'
import {
    activeBattlePass,
    battlePassExpCurve,
    battlePassModel,
    battlePassRow,
    fullBattlePassSnapshot,
    prepareBattlePass,
    readBattlePass,
    requireBattlePass,
} from './battle-pass.js'
import { battlePassLevelInfo } from './battle-pass-buy-level.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { battlePassAbyssRule, battlePassAbyssValue } from './battle-pass-abyss.js'
import { reconcileBattlePassGachaHistory } from './battle-pass-gacha-history.js'
import { reconcileBattlePassOrderHistory } from './battle-pass-order-history.js'
import { kiboSurveyPeriod, kiboSurveyTaskRule, kiboSurveyTaskValue } from './activity-kibo-survey.js'
import { jiyiAchievementRule, jiyiAchievementValue } from './jiyi-pavillion.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { abyssTables } from './abyss-catalog.js'
import {
    productionProgressRule,
    productionProgressPeriodKey,
    productionProgressPeriodValue,
} from './production-progress.js'
const catalogues = new WeakMap(),
    eventShapes = new Map([
        [12001, 1],
        [11006, 1],
        [13109, 3],
        [15004, 3],
        [15007, 3],
        [15071, 2],
        [15011, 1],
        [12072, 2],
        [15014, 1],
        [15006, 3],
        [15005, 3],
        [15003, 3],
    ])
function showRules(tables, text) {
    if (!text) return []
    const result = []
    for (const token of String(text).split('|')) {
        const [kind, id, ...extra] = token.split('#').map(Number)
        if (conditionTimeRule(tables, [kind, id, ...extra])) {
            result.push([kind, id])
            continue
        }
        if (kind !== 12042 || !Number.isSafeInteger(id) || id <= 0 || id > 0xffffffff || extra.length) return null
        const system = tables.find('system_unlock', id)
        if (!system || system.homeUnlock) return null
        result.push([kind, id])
    }
    return result
}
function systemReady(tables, state, id) {
    const open = preparedSystemAccess(tables, state, id)
    if (open !== undefined) return open
    // Keep the former initial-condition fallback only before system authority
    // is prepared. Current SystemUnlockCond0602c547 reads the permanent flag.
    return String(tables.find('system_unlock', id).unlockCondi || '')
        .split('|')
        .filter(Boolean)
        .every((gate) => {
            const rule = gate.split('#').map(Number),
                [kind, a, b] = rule
            if (kind === 12045 && rule.length === 3) return taskNodeCompleted(state, a, b)
            if (kind === 2007 && rule.length === 2)
                return (readDraftField(state, 'taskRecords') ?? []).some((r) => r.task_id === a && r.count > 0)
            return kind === 2004 && rule.length === 2 && state.player.basic_info.lv >= a
        })
}
function showReady(tables, row, state, now) {
    return (
        row.showRules?.every(([kind, id]) =>
            kind === 16075 ? conditionTimeValue(tables, id, now) : systemReady(tables, state, id),
        ) ?? false
    )
}
export function battlePassTaskModel(tables) {
    if (!catalogues.has(tables)) {
        const game = new Map(tables.get('game').map((r) => [r.title, r.value])),
            hour = Number(game.get('DAILY_REFRESH_TIME')),
            weekday = Number(game.get('WEEKLY_REFRESH_TIME'))
        ensure(
            Number.isInteger(hour) &&
                hour >= 0 &&
                hour < 24 &&
                Number.isInteger(weekday) &&
                weekday >= 1 &&
                weekday <= 7,
            'Invalid battle pass refresh calendar',
            ErrorCode.BattlePassConfInvalid,
        )
        const rows = tables.get('battle_pass_task').map((original) => {
            const row = battlePassRow('battle_pass_task', original),
                tokens = String(row.condition).split('|').map(Number),
                [kind, ...args] = tokens
            ensure(
                tokens.every((n) => Number.isSafeInteger(n) && n >= 0) && row.param > 0 && [1, 2, 3].includes(row.type),
                'Invalid battle pass task configuration',
                ErrorCode.BattlePassConfInvalid,
            )
            const specificCatch = kind === 12014 && args.at(-1) === row.param && captureSpecificRule(tables, tokens)
            const abyssStars =
                kind === 13124 &&
                row.type === 3 &&
                args[0] === 3 &&
                args[1] === row.param &&
                abyssPolicy.battlePassStars === 'earned-best-increase' &&
                journeyAbyssStarsRule(tables, tokens)
            const event =
                specificCatch ||
                abyssStars ||
                (eventShapes.get(kind) === args.length &&
                    args.at(-1) === row.param &&
                    args.slice(0, -1).every((n) => n === 0))
            const visibility = showRules(tables, row.showCondition)
            const endings = kind === 80003 ? compileCultCondition(tables, tokens) : null
            const consumption =
                kind === 15099 && args.length === 3 && args[0] === 10 && args[1] > 0 && args[2] === row.param
            if (consumption)
                ensure(
                    tables.find('currency', args[1]) && row.param <= 0xffffffff,
                    'Battle pass consumption currency or target configuration is unavailable',
                    ErrorCode.BattlePassConfInvalid,
                )
            const supported =
                event ||
                (row.type === 3 && tokens.at(-1) === row.param && kiboSurveyTaskRule(tables, tokens)) ||
                (row.type === 3 &&
                    kind === 16001 &&
                    tokens.at(-1) === row.param &&
                    jiyiAchievementRule(tables, tokens)) ||
                battlePassAbyssRule(tables, row, tokens) ||
                (row.type === 2 && tokens.at(-1) === row.param && materialClearRule(tables, tokens)) ||
                (row.type === 2 && tokens.at(-1) === row.param && productionProgressRule(tables, tokens)) ||
                (row.type === 2 && tokens.at(-1) === row.param && mainEntrustClearRule(tables, tokens)) ||
                (row.type === 3 && tokens.at(-1) === row.param && repeatClearRule(tables, tokens)) ||
                ([15008, 15009].includes(kind) && args.length === 1 && args[0] === row.param) ||
                (kind === 2007 && args.length === 1 && args[0] > 0) ||
                endings?.target === row.param ||
                (kind === 12029 && args.length === 3 && args[0] === 10 && args[1] > 0 && args[2] === row.param) ||
                (consumption && ![901, 902].includes(args[1]))
            return {
                ...row,
                kind,
                args,
                endings,
                event,
                eventKey: specificCatch || abyssStars ? tokens.slice(0, -1).join(':') : kind,
                supported: supported && visibility !== null,
                showRules: visibility,
                expRewards: parseRewards(row.exp),
            }
        })
        const byEventKind = new Map(),
            catchKeys = new Map(),
            resourceKeys = new Set(),
            taskIds = [],
            endingRules = [],
            abyssLevelIds = [],
            surveyIds = new Set(),
            timeIds = new Set(),
            systemIds = new Set()
        for (const row of rows) {
            for (const [kind, id] of row.showRules ?? []) {
                if (kind === 12042) systemIds.add(id)
                if (kind === 16075) timeIds.add(id)
            }
            if (row.event) {
                if (row.kind === 12014) catchKeys.set(row.args[1], row.eventKey)
                if (!byEventKind.has(row.eventKey)) byEventKind.set(row.eventKey, [])
                byEventKind.get(row.eventKey).push(row)
            }
            if (row.kind === 12029 && row.supported) resourceKeys.add(row.args[0] + ':' + row.args[1])
            if (row.kind === 2007 && row.supported) taskIds.push(row.args[0])
            if (row.endings && row.supported) endingRules.push(row.endings)
            if (row.kind === 13111 && row.supported) abyssLevelIds.push(row.args[0])
            if (row.kind === 81012 && row.supported) surveyIds.add(row.args[0])
        }
        catalogues.set(tables, {
            rows,
            bySeason: new WeakMap(),
            hour,
            weekday,
            byEventKind,
            catchKeys,
            resourceKeys,
            taskIds,
            endingRules,
            abyssLevelIds,
            surveyIds: [...surveyIds],
            jiyiRules: rows.filter((row) => row.kind === 16001 && row.supported).map((row) => [row.kind, ...row.args]),
            timeIds: [...timeIds],
            systemIds: [...systemIds],
            visibilityTimes: rows
                .flatMap((r) => [r.showTime, r.endTime])
                .filter(Boolean)
                .map(DateTime),
        })
    }
    return catalogues.get(tables)
}
export function seasonTasks(model, season) {
    // activeBattlePass wraps the same config row with a time-dependent deadline.
    // Share only the row selection, never visibility, counters or deadlines.
    let rows = model.bySeason.get(season.row)
    if (!rows) {
        const teams = [season.row.taskIdDay, season.row.taskIdWeek, season.row.taskIdForever]
        rows = model.rows.filter((r) => teams[r.type - 1] === r.teamId)
        model.bySeason.set(season.row, rows)
    }
    return rows
}
function periods(tables, state, prepared, now) {
    const model = battlePassTaskModel(tables),
        day = Math.floor((now + (8 - model.hour) * 3600) / 86400),
        week = Math.floor((day + 4 - model.weekday) / 7),
        tasks = (prepared.ledger.tasks ??= {})
    if (tasks.week?.key !== week) prepared.ledger.curr_week_exp = 0
    for (const [name, key] of [
        ['day', day],
        ['week', week],
        ['forever', prepared.key],
    ])
        if (tasks[name]?.key !== key) tasks[name] = { key, counts: {}, claimed: [] }
    for (const task of Object.values(tasks))
        ensure(
            task &&
                task.counts &&
                !Array.isArray(task.counts) &&
                Object.values(task.counts).every((n) => Number.isSafeInteger(n) && n >= 0) &&
                Array.isArray(task.claimed) &&
                task.claimed.every((n) => Number.isSafeInteger(n) && n > 0),
            'Invalid saved battle pass task counters',
            ErrorCode.GameConfig,
        )
    // An authenticated request establishes this day's online/login condition.
    tasks.day.counts[12001] = 1
    reconcileBattlePassGachaHistory(state, prepared, now, seasonTasks(model, prepared.season))
    reconcileBattlePassOrderHistory(
        state,
        prepared,
        now,
        seasonTasks(model, prepared.season),
        ((week + 1) * 7 - 4 + model.weekday) * 86400 - (8 - model.hour) * 3600,
    )
    return {
        model,
        tasks: prepared.ledger.tasks,
        dayEnd: (day + 1) * 86400 - (8 - model.hour) * 3600,
        weekEnd: ((week + 1) * 7 - 4 + model.weekday) * 86400 - (8 - model.hour) * 3600,
    }
}
export function prepareBattlePassTaskPeriods(tables, state, now, prepared = prepareBattlePass(tables, state, now)) {
    if (!prepared) return null
    const model = battlePassTaskModel(tables),
        day = Math.floor((now + (8 - model.hour) * 3600) / 86400),
        week = Math.floor((day + 4 - model.weekday) / 7),
        tasks = prepared.ledger.tasks
    if (tasks?.day?.key !== day || tasks?.week?.key !== week || tasks?.forever?.key !== prepared.key)
        periods(tables, state, prepared, now)
    else {
        reconcileBattlePassGachaHistory(state, prepared, now, seasonTasks(model, prepared.season))
        reconcileBattlePassOrderHistory(
            state,
            prepared,
            now,
            seasonTasks(model, prepared.season),
            ((week + 1) * 7 - 4 + model.weekday) * 86400 - (8 - model.hour) * 3600,
        )
    }
    return prepared
}
function period(tasks, type) {
    return tasks[['day', 'week', 'forever'][type - 1]]
}
function value(tables, state, row, taskPeriod, now) {
    if (!row.supported) return 0
    if (row.event) return taskPeriod.counts[row.eventKey] ?? 0
    if (row.kind === 15099) return taskPeriod.counts[`spent:${row.args[0]}:${row.args[1]}`] ?? 0
    if (row.kind === 12018) return productionProgressPeriodValue(tables, taskPeriod.counts, [row.kind, ...row.args])
    if (row.kind === 15010) return materialClearPeriodValue(tables, taskPeriod.counts, [row.kind, ...row.args])
    if (row.kind === 12251) return mainEntrustClearPeriodValue(tables, taskPeriod.counts, [row.kind, ...row.args])
    if (row.kind === 81000) return repeatClearPeriodValue(tables, taskPeriod.counts, [row.kind, ...row.args])
    if (row.kind === 15008) return state.dailyActive?.day?.active ?? 0
    if (row.kind === 15009) return state.dailyActive?.week?.active ?? 0
    if (row.kind === 13111) return battlePassAbyssValue(tables, state, row.args[0], now)
    if (row.kind === 81012) return kiboSurveyTaskValue(tables, state, row.args[0], now)
    if (row.kind === 16001) return jiyiAchievementValue(tables, state, [row.kind, ...row.args])
    if (row.kind === 2007)
        return Number(
            (readDraftField(state, 'taskRecords') ?? []).some((r) => r.task_id === row.args[0] && r.count > 0),
        )
    if (row.endings) return currentCultEndingCount(state, row.endings)
    if (row.kind === 12029)
        return state.battlePassResources?.[state.battlePass?.activeKey]?.[row.args[0] + ':' + row.args[1]] ?? 0
    return 0
}
// Import prepares the same day/week keys and terminal times as live play.
export { periods as initializeBattlePassPeriods }
export function battlePassTaskDeadline(row, p, season) {
    if (row.endTime) return DateTime(row.endTime)
    if (row.type === 1) return p.dayEnd
    if (row.type === 2) return p.weekEnd
    return season.effectiveEnd
}
function taskInfo(tables, state, now, prepared, p, row) {
    if (row.showRules && !showReady(tables, row, state, now)) return
    if (row.showTime && DateTime(row.showTime) > now) return
    const t = period(p.tasks, row.type),
        end = battlePassTaskDeadline(row, p, prepared.season),
        captured = t.captured?.[row.id],
        base =
            captured?.condition === row.condition &&
            Number.isSafeInteger(captured.count) &&
            captured.count > 0 &&
            captured.count <= row.param
                ? captured.count
                : 0
    const count = Math.min(row.param, base + value(tables, state, row, t, now)),
        status = t.claimed.includes(row.id) ? 2 : end <= now ? 3 : count >= row.param ? 1 : 0
    return {
        task_id: row.id,
        curr_count: count,
        state: status,
        // Tasks without an individual deadline use the season header.
        end_time: row.type === 3 && !row.endTime ? '0' : String(end),
    }
}
export function battlePassTaskSnapshot(tables, state, now, prepared = prepareBattlePass(tables, state, now)) {
    if (!prepared) return { day_task: [], week_task: [], forever_task: [], weekEnd: 0 }
    const p = periods(tables, state, prepared, now),
        out = { day_task: [], week_task: [], forever_task: [], weekEnd: p.weekEnd, timedTasks: '' }
    for (const row of seasonTasks(p.model, prepared.season)) {
        const info = taskInfo(tables, state, now, prepared, p, row)
        if (!info) continue
        if (row.showRules?.some(([kind]) => kind === 16075)) out.timedTasks += row.id + ','
        out[['day_task', 'week_task', 'forever_task'][row.type - 1]].push(info)
    }
    return out
}
// Avoid a dependency on the broad activity catalogue while sharing the exact +8 time parser.
import { configTime as DateTime } from './shops.js'
function draft(tables, state, now) {
    const root = readDraftField(state, 'battlePass')
    if (!root?.activeKey) return null
    const next = { ...root, seasons: { ...root.seasons } }
    state.battlePass = next
    const prepared = prepareBattlePass(tables, state, now)
    if (!prepared) return null
    prepared.ledger = next.seasons[prepared.key] = { ...prepared.ledger, tasks: { ...prepared.ledger.tasks } }
    for (const name of ['day', 'week', 'forever'])
        if (prepared.ledger.tasks[name])
            prepared.ledger.tasks[name] = {
                ...prepared.ledger.tasks[name],
                counts: { ...prepared.ledger.tasks[name].counts },
            }
    return prepared
}
// Only skip an already saturated event in the same initialized periods.
// A new day, week or season still goes through the normal rollover path.
function eventAtCap(tables, state, model, rows, kind, now) {
    const root = readDraftField(state, 'battlePass')
    const tasks = root.seasons?.[root.activeKey]?.tasks
    if (!tasks || !rows.every((row) => period(tasks, row.type)?.counts?.[kind] === row.param)) return false
    const day = Math.floor((now + (8 - model.hour) * 3600) / 86400)
    const week = Math.floor((day + 4 - model.weekday) / 7)
    return (
        tasks.day?.key === day &&
        tasks.week?.key === week &&
        tasks.forever?.key === root.activeKey &&
        !!readBattlePass(tables, state, now)
    )
}
// Only called for a won, non-expired final room. The stored best already
// includes any inherited stars, so they never become a new pass gain.
export function recordBattlePassAbyssStars(tables, state, mode, previous, stars, now) {
    if (mode !== 3 || stars <= previous) return false
    return recordBattlePassProgress(tables, state, `13124:${mode}`, stars - previous, now)
}
export function recordBattlePassCapture(tables, state, petId, now) {
    const key = battlePassTaskModel(tables).catchKeys.get(petId)
    return key !== undefined && recordBattlePassProgress(tables, state, key, 1, now)
}
export function recordBattlePassProgress(tables, state, kind, amount, now) {
    if (!readDraftField(state, 'battlePass')?.activeKey) return false
    const model = battlePassTaskModel(tables),
        rows = model.byEventKind.get(kind)
    if (!rows || eventAtCap(tables, state, model, rows, kind, now)) return false
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const p = periods(tables, state, prepared, now),
        teams = [prepared.season.row.taskIdDay, prepared.season.row.taskIdWeek, prepared.season.row.taskIdForever]
    let changed = false
    const caps = new Map()
    for (const row of rows) {
        if (teams[row.type - 1] !== row.teamId || !showReady(tables, row, state, now)) continue
        caps.set(row.type, Math.max(caps.get(row.type) ?? 0, row.param))
    }
    // One event increments each period+kind once, even when future tables
    // define several targets for the same condition kind in that period.
    for (const [type, cap] of caps) {
        const target = period(p.tasks, type),
            previous = target.counts[kind] ?? 0,
            count = Math.min(cap, previous + amount)
        if (count !== previous) {
            target.counts[kind] = count
            changed = true
        }
    }
    if (changed) prepared.ledger.taskRevision = (prepared.ledger.taskRevision ?? 0) + 1
    return changed
}
export function recordBattlePassAcquisition(tables, state, type, id, amount) {
    if (type !== 10 || !state.battlePass?.activeKey) return
    const model = battlePassTaskModel(tables)
    if (!model.resourceKeys.has(type + ':' + id)) return
    const season = state.battlePass.activeKey,
        root = state.battlePassResources ?? {},
        counts = root[season] ?? {},
        key = type + ':' + id
    state.battlePassResources = {
        ...root,
        [season]: { ...counts, [key]: Math.min(0xffffffff, (counts[key] ?? 0) + amount) },
    }
}
function taskSignature(prepared, data) {
    return JSON.stringify([
        prepared.key,
        prepared.ledger.level,
        prepared.ledger.exp,
        prepared.ledger.curr_week_exp,
        data,
    ])
}
function pushTaskSnapshot(c, prepared, data, signature) {
    prepared.ledger.taskSignature = signature
    // Only 18000 rebuilds the visible task list and both countdowns.
    // Omitting a hidden task in an 18006 batch leaves its old entry intact.
    if (
        prepared.ledger.publishedTimedTasks !== data.timedTasks ||
        prepared.ledger.publishedWeekEnd !== data.weekEnd ||
        prepared.ledger.publishedSeasonEnd !== prepared.season.effectiveEnd
    ) {
        c.pushBefore('SCProtoBattlePassSync', fullBattlePassSnapshot(prepared, data))
        return
    }
    c.pushBefore('SCProtoBattlePassBatchTaskSync', {
        one_task: [...data.day_task, ...data.week_task, ...data.forever_task],
        info: battlePassLevelInfo(prepared.season, prepared.ledger),
    })
}
export function publishBattlePassTasks(c, prepared, data = battlePassTaskSnapshot(c.tables, c.state, c.now, prepared)) {
    // The request's final change check can reuse this observation unless
    // another producer changes one of the task inputs after the claim.
    prepared.ledger.observedSources = taskSources(c, prepared)
    pushTaskSnapshot(c, prepared, data, taskSignature(prepared, data))
}
export function notifyChangedBattlePassTasks(c) {
    const prepared = prepareBattlePass(c.tables, c.state, c.now)
    if (!prepared) return false
    const data = battlePassTaskSnapshot(c.tables, c.state, c.now, prepared),
        signature = taskSignature(prepared, data)
    if (signature === prepared.ledger.taskSignature) return false
    pushTaskSnapshot(c, prepared, data, signature)
    return true
}
// Everything in the comparison below that changes with time alone.
export function battlePassPeriod(tables, now) {
    const season = activeBattlePass(tables, now)
    if (!season) return ''
    const model = battlePassTaskModel(tables)
    return [
        season.row.id,
        season.start,
        Math.floor((now + (8 - model.hour) * 3600) / 86400),
        model.visibilityTimes.filter((time) => time <= now).length,
        ...model.timeIds.map((id) => Number(conditionTimeValue(tables, id, now))),
        model.abyssLevelIds.length ? activeAbyssRotation(abyssTables(tables), now)?.id : 0,
        ...model.surveyIds.map((id) => kiboSurveyPeriod(tables, id, now)),
    ].join(':')
}
function taskSources(c, p) {
    const model = battlePassTaskModel(c.tables),
        day = Math.floor((c.now + (8 - model.hour) * 3600) / 86400),
        week = Math.floor((day + 4 - model.weekday) / 7)
    return [
        p.key,
        p.season.effectiveEnd,
        day,
        week,
        p.ledger.taskRevision ?? 0,
        p.ledger.level,
        p.ledger.exp,
        p.ledger.curr_week_exp,
        readDraftField(c.state, 'dailyActive')?.day?.active ?? 0,
        readDraftField(c.state, 'dailyActive')?.week?.active ?? 0,
        model.visibilityTimes.filter((time) => time <= c.now).length,
        ...model.systemIds.map((id) => Number(systemReady(c.tables, c.state, id))),
        ...model.timeIds.map((id) => Number(conditionTimeValue(c.tables, id, c.now))),
        ...model.taskIds.map((id) =>
            Number((readDraftField(c.state, 'taskRecords') ?? []).some((r) => r.task_id === id && r.count > 0)),
        ),
        ...model.endingRules.map((rule) => currentCultEndingCount(c.state, rule)),
        ...model.abyssLevelIds.map((id) => battlePassAbyssValue(c.tables, c.state, id, c.now)),
        ...model.surveyIds.map((id) => kiboSurveyTaskValue(c.tables, c.state, id, c.now)),
        ...model.jiyiRules.map((rule) => jiyiAchievementValue(c.tables, c.state, rule)),
        ...[...model.resourceKeys].map((key) => c.state.battlePassResources?.[p.key]?.[key] ?? 0),
    ].join(':')
}
// 13111 reads the abyss ledger, not a pass counter. Its notification must
// also work when the elite-kill counter was already capped before this fight.
export function notifyCombatBattlePass(c, before) {
    if (before === readDraftField(c.state, 'battlePass')) {
        if (!c.abyssLevelImproved || !battlePassTaskModel(c.tables).abyssLevelIds.includes(c.abyssLevelImproved)) return
        if (!draft(c.tables, c.state, c.now)) return
    }
    notifyBattlePassTasks(c)
}
export function notifyBattlePassTasks(c) {
    // Most requests change none of the sources. Open the ledger only then.
    let p = readBattlePass(c.tables, c.state, c.now) ?? prepareBattlePass(c.tables, c.state, c.now)
    if (!p) return
    const source = taskSources(c, p)
    if (source === p.ledger.observedSources) return
    p = prepareBattlePass(c.tables, c.state, c.now)
    const data = battlePassTaskSnapshot(c.tables, c.state, c.now, p),
        signature = taskSignature(p, data)
    p.ledger.observedSources = source
    requestStateWrite(c.state, 'battlePass')
    if (signature === p.ledger.taskSignature) return
    pushTaskSnapshot(c, p, data, signature)
}
function closeTask(ledger, row) {
    const tasks = period(ledger.tasks, row.type)
    tasks.claimed = [...tasks.claimed, row.id]
}
function grantTaskExp(c, prepared, row) {
    const { ledger, season } = prepared,
        model = battlePassModel(c.tables),
        curve = battlePassExpCurve(c.tables, season),
        cap = Number(model.constants.get('BATTLE_PASS_WEEKLY_LIMIT'))
    ensure(
        Number.isSafeInteger(cap) && cap > 0,
        'Invalid battle pass XP configuration',
        ErrorCode.BattlePassConfInvalid,
    )
    const weekly = row.type !== 3,
        available = weekly ? Math.max(0, cap - ledger.curr_week_exp) : 0xffffffff
    ensure(ledger.level < season.maxLevel, 'Battle pass maximum level reached', ErrorCode.BattlePassLevelExceeded)
    if (!available) {
        // Client explicitly confirms claiming without XP at the weekly cap.
        // Close the receipt; keeping FINISH would leave an endless clickable task.
        closeTask(ledger, row)
        ledger.taskRevision = (ledger.taskRevision ?? 0) + 1
        return []
    }
    ensure(
        row.expRewards.length === 1 && row.expRewards[0].itemtype === 10 && row.expRewards[0].itemid === 50,
        'Invalid battle pass task XP reward',
        ErrorCode.BattlePassConfInvalid,
    )
    const rewards = grantRewards(c.tables, c.state, row.expRewards, 0, {
        battlePassExp: (n) => {
            const amount = Math.min(n, available)
            let total = ledger.exp + amount
            while (ledger.level < season.maxLevel && total >= curve) {
                total -= curve
                ledger.level++
            }
            ledger.exp = total
            if (weekly) ledger.curr_week_exp += amount
            return amount
        },
    })
    closeTask(ledger, row)
    ledger.taskRevision = (ledger.taskRevision ?? 0) + 1
    return rewards
}
export function claimBattlePassTask(c, r) {
    const p = requireBattlePass(c),
        model = battlePassTaskModel(c.tables),
        row = seasonTasks(model, p.season).find((x) => x.id === r.task_id)
    ensure(row, 'Battle pass task not found', ErrorCode.BattlePassTaskNotFound)
    const current = periods(c.tables, c.state, p, c.now)
    const info = taskInfo(c.tables, c.state, c.now, p, current, row)
    ensure(info, 'Battle pass task is not available', ErrorCode.BattlePassTaskNotFound)
    if (info.state === 2) {
        publishBattlePassTasks(c, p)
        return { rewards: [] }
    }
    ensure(row.supported, 'Battle pass task condition not implemented', ErrorCode.FunctionClosed)
    ensure(info.state === 1, 'Battle pass task is not finished', ErrorCode.BattlePassTaskNotFinished)
    const rewards = grantTaskExp(c, p, row)
    publishBattlePassTasks(c, p)
    return { rewards, ...(rewards.length ? { src: rewardSource(c.tables, 'battlePassTask') } : {}) }
}

export { grantTaskExp as grantBattlePassTaskExp }

export function recordBattlePassConsumption(tables, state, type, id, amount, now) {
    if (!readDraftField(state, 'battlePass')?.activeKey) return false
    const rows = battlePassTaskModel(tables).rows.filter(
        (row) => row.supported && row.kind === 15099 && row.args[0] === type && row.args[1] === id,
    )
    if (!rows.length) return false
    ensure(
        Number.isSafeInteger(amount) && amount > 0 && amount <= 0xffffffff,
        'Invalid battle pass consumption amount',
        ErrorCode.GameConfig,
    )
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const p = periods(tables, state, prepared, now),
        types = new Set(),
        teams = [prepared.season.row.taskIdDay, prepared.season.row.taskIdWeek, prepared.season.row.taskIdForever]
    for (const row of rows) {
        if (
            teams[row.type - 1] !== row.teamId ||
            !showReady(tables, row, state, now) ||
            (row.showTime && DateTime(row.showTime) > now) ||
            (row.endTime && DateTime(row.endTime) <= now)
        )
            continue
        types.add(row.type)
    }
    let changed = false
    const key = `spent:${type}:${id}`
    for (const kind of types) {
        const target = period(p.tasks, kind),
            previous = target.counts[key] ?? 0,
            count = previous >= 0xffffffff ? previous : Math.min(0xffffffff, previous + amount)
        if (count === previous) continue
        target.counts[key] = count
        if (count === 0xffffffff)
            console.warn(
                '[battle-pass-consumption]',
                JSON.stringify({
                    reason: 'counter-saturated',
                    season: prepared.key,
                    period: kind,
                    resourceType: type,
                    resourceId: id,
                }),
            )
        changed = true
    }
    if (changed) {
        const revision = prepared.ledger.taskRevision ?? 0
        ensure(
            Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
            'Consumption task revision overflow',
            ErrorCode.GameConfig,
        )
        prepared.ledger.taskRevision = revision + 1
    }
    return changed
}

// The caller has granted and validated these actual production outputs. Keep
// their typed selectors; a scalar12018 or lifetime craft total is not a week.
export function recordBattlePassProductionOutput(tables, state, build, rewards, now) {
    if (!state.battlePass?.activeKey) return false
    const matches = (row, output) =>
        row.args[0] === build.build_type &&
        row.args[1] === output.itemtype &&
        (row.args[2] === 0 || row.args[2] === output.itemid)
    const rows = battlePassTaskModel(tables).rows.filter(
        (row) =>
            row.type === 2 &&
            row.kind === 12018 &&
            row.supported &&
            productionProgressRule(tables, [row.kind, ...row.args]),
    )
    if (!rows.some((row) => rewards.some((output) => matches(row, output)))) return false
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const eligible = rows.filter(
        (row) =>
            row.teamId === prepared.season.row.taskIdWeek &&
            showReady(tables, row, state, now) &&
            (!row.showTime || DateTime(row.showTime) <= now) &&
            (!row.endTime || now < DateTime(row.endTime)),
    )
    if (!eligible.length) return false
    const target = periods(tables, state, prepared, now).tasks.week,
        amounts = new Map()
    productionProgressPeriodValue(tables, target.counts, [eligible[0].kind, ...eligible[0].args])
    for (const output of rewards) {
        if (!eligible.some((row) => matches(row, output))) continue
        ensure(
            Number.isSafeInteger(output.itemnum) && output.itemnum > 0 && output.itemnum <= 0xffffffff,
            'Malformed production period quantity',
            ErrorCode.GameConfig,
        )
        const key = productionProgressPeriodKey(build.build_type, output)
        amounts.set(key, (amounts.get(key) ?? 0) + output.itemnum)
    }
    if (!amounts.size) return false
    for (const [key, amount] of amounts) {
        const count = (target.counts[key] ?? 0) + amount
        ensure(
            Number.isSafeInteger(count) && count <= 0xffffffff,
            'Production period count overflow',
            ErrorCode.GameConfig,
        )
        target.counts[key] = count
    }
    const revision = prepared.ledger.taskRevision ?? 0
    ensure(
        Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
        'Production task revision overflow',
        ErrorCode.GameConfig,
    )
    prepared.ledger.taskRevision = revision + 1
    return true
}

export function recordBattlePassMaterialClear(tables, state, tuple, now) {
    if (!state.battlePass?.activeKey) return false
    const model = battlePassTaskModel(tables),
        rows = model.rows.filter(
            (row) =>
                row.kind === 15010 &&
                materialClearRule(tables, [row.kind, ...row.args]) &&
                materialClearMatches([row.kind, ...row.args], tuple),
        )
    if (!rows.length) return false
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const eligible = rows.filter(
        (row) =>
            row.type === 2 &&
            row.teamId === prepared.season.row.taskIdWeek &&
            showReady(tables, row, state, now) &&
            (!row.showTime || DateTime(row.showTime) <= now) &&
            (!row.endTime || now < DateTime(row.endTime)),
    )
    if (!eligible.length) return false
    const p = periods(tables, state, prepared, now),
        target = p.tasks.week,
        key = materialClearKey(tables, tuple),
        old = target.counts[key] ?? 0
    ensure(
        Number.isSafeInteger(old) && old >= 0 && old < 0xffffffff,
        'Typed material clear count overflow',
        ErrorCode.GameConfig,
    )
    // Typed source integrity is checked before extending this period; old
    // untyped scalar15010 is deliberately ignored by the dedicated reader.
    materialClearPeriodValue(tables, target.counts, [eligible[0].kind, ...eligible[0].args])
    target.counts[key] = old + 1
    const revision = prepared.ledger.taskRevision ?? 0
    ensure(
        Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
        'Typed material task revision overflow',
        ErrorCode.GameConfig,
    )
    prepared.ledger.taskRevision = revision + 1
    return true
}

export function recordBattlePassMainEntrustClear(tables, state, now) {
    if (!state.battlePass?.activeKey) return false
    const model = battlePassTaskModel(tables)
    const rows = model.rows.filter(
        (row) =>
            row.type === 2 && row.param === row.args.at(-1) && mainEntrustClearRule(tables, [row.kind, ...row.args]),
    )
    if (!rows.length) return false
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const eligible = rows.filter(
        (row) =>
            row.teamId === prepared.season.row.taskIdWeek &&
            showReady(tables, row, state, now) &&
            (!row.showTime || DateTime(row.showTime) <= now) &&
            (!row.endTime || now < DateTime(row.endTime)),
    )
    if (!eligible.length) return false
    const target = periods(tables, state, prepared, now).tasks.week
    mainEntrustClearPeriodValue(tables, target.counts, [eligible[0].kind, ...eligible[0].args])
    const key = mainEntrustClearKey(tables),
        old = target.counts[key] === undefined ? 0 : target.counts[key]
    ensure(
        Number.isSafeInteger(old) && old >= 0 && old < 0xffffffff,
        'Main commission period count overflow',
        ErrorCode.GameConfig,
    )
    target.counts[key] = old + 1
    const revision = prepared.ledger.taskRevision === undefined ? 0 : prepared.ledger.taskRevision
    ensure(
        Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
        'Main commission task revision overflow',
        ErrorCode.GameConfig,
    )
    prepared.ledger.taskRevision = revision + 1
    return true
}

export function recordBattlePassRepeatClear(tables, state, tuple, now) {
    if (!state.battlePass?.activeKey) return false
    const rows = battlePassTaskModel(tables).rows.filter(
        (row) =>
            row.type === 3 &&
            row.param === row.args.at(-1) &&
            repeatClearRule(tables, [row.kind, ...row.args]) &&
            repeatClearMatches(tables, [row.kind, ...row.args], tuple),
    )
    if (!rows.length) return false
    const prepared = draft(tables, state, now)
    if (!prepared) return false
    const eligible = rows.filter(
        (row) =>
            row.teamId === prepared.season.row.taskIdForever &&
            showReady(tables, row, state, now) &&
            (!row.showTime || DateTime(row.showTime) <= now) &&
            (!row.endTime || now < DateTime(row.endTime)),
    )
    if (!eligible.length) return false
    const target = periods(tables, state, prepared, now).tasks.forever
    repeatClearPeriodValue(tables, target.counts, [eligible[0].kind, ...eligible[0].args])
    const key = repeatClearKey(tables, tuple),
        old = target.counts[key] === undefined ? 0 : target.counts[key]
    ensure(
        Number.isSafeInteger(old) && old >= 0 && old < 0xffffffff,
        'Repeat clear season count overflow',
        ErrorCode.GameConfig,
    )
    target.counts[key] = old + 1
    const revision = prepared.ledger.taskRevision === undefined ? 0 : prepared.ledger.taskRevision
    ensure(
        Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
        'Repeat clear task revision overflow',
        ErrorCode.GameConfig,
    )
    prepared.ledger.taskRevision = revision + 1
    return true
}
