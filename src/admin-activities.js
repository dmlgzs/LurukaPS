import { repeatClearActivityLevels, repeatClearRevision } from './repeat-event-progress.js'
import { repeatStarTrustedCount } from './repeat-star-progress.js'
import { activityLoginDayRange, setActivityLoginDays } from './activity-login-days.js'
import { repeatSnapshot, repeatTaskSnapshot } from './repeat-event.js'
import { finishConditionLeaves } from './finish-condition-engine.js'
import { permanentRunGuid } from './growup-initial-perks.js'
import { parseRewards } from './rewards.js'
import { AdminMailError } from './admin-mail.js'

const DAY = 86400
const REWARDS = '奖励（勾选为已领取）'
const FOLLOW_TYPE = 2 // The only follow reward the client offers.
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const option = (id, name) => ({ id, name, enabled: true })
const toggled = (ids, id, on) => (on ? [...new Set([...ids, id])] : ids.filter((other) => other !== id))
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
const without = (rows, drop) => Object.fromEntries(Object.entries(rows ?? {}).filter(([key, row]) => !drop(key, row)))

// Progress of one player's activities. Fields exist only for what an activity
// stores for itself; progress read from tasks, levels or the pet handbook is
// changed there and shown here only through the reward it completes.
export class AdminActivities {
    constructor(gm) {
        this.gm = gm
        this.game = gm.game
        this.tables = gm.game.tables
    }
    rows() {
        this.editable ??= this.game.activities.rows.filter(
            (row) =>
                !this.game.activities.guideIssues.has(row.id) &&
                ([3, 4, 30, 70, 100, 110, 150, 350].includes(row.type) || this.rewards(row).length),
        )
        return this.editable
    }
    rewards(row) {
        return this.game.activities.rewardsByGroup.get(row.id) ?? []
    }
    entry(state, row) {
        return state.activities?.[row.id]
    }
    signDays(row) {
        return this.tables
            .get('game_events_day_attendance' + (row.type === 3 ? '' : '_2d'))
            .filter((day) => day.eventId === row.systemId).length
    }
    submissions(row) {
        return this.tables.get('game_events_subitem').filter((item) => item.groupId === row.systemId)
    }
    courses(row) {
        return this.rewards(row).flatMap((reward) =>
            finishConditionLeaves(reward.finishCondition)
                .filter((leaf) => leaf[0] === 61014)
                .map((leaf) => leaf[2]),
        )
    }
    levels(row) {
        return repeatClearActivityLevels(this.tables, row.id) ?? []
    }
    period(state, row, now) {
        const window = this.game.activities.window(row, now),
            key = row.id + ':' + window.start_time
        return { key, window, saved: state.repeatActivityClearProgress?.periods?.[key] }
    }
    values(state, row, now) {
        const entry = this.entry(state, row) ?? {},
            values = {}
        if (row.type === 3 || row.type === 4) {
            const sign = row.type === 3 ? entry.sign : entry.versionSign
            values.signDays = sign?.count ?? 0
            values.signClaimed = sign?.reward_count ?? 0
        } else if (row.type === 30)
            for (const { id } of this.submissions(row)) values['submit' + id] = !!entry.submissions?.includes(id)
        else if (row.type === 70) {
            const { targets, lastDay } = this.game.activities.ndayModel(row),
                day = (time) => this.game.activities.day(time)
            values.targetDay = entry.opened ? Math.min(lastDay, Math.max(1, day(now) - day(entry.opened) + 1)) : 1
            for (const { id } of targets)
                values['target' + id] = entry.nday_claims?.includes(id) ? 2 : entry.nday_finished?.includes(id) ? 1 : 0
            for (const { id } of this.tables.get('seven_day_target_reward'))
                values['total' + id] = !!entry.nday_totals?.includes(id)
        } else if (row.type === 100) {
            for (const level of this.levels(row)) {
                const modes = state.repeatEvent?.levels?.[row.id + ':' + level]?.mode_save_data
                values['stars' + level] = repeatStarTrustedCount(modes?.find((mode) => mode.mode === 1)) ?? 0
            }
            if (this.game.activities.active(row, state, now)) {
                const saved = this.period(state, row, now).saved
                values.clears = Object.values(saved?.counts ?? {}).reduce(
                    (total, count) => total + count,
                    saved?.captured_total ?? 0,
                )
            }
        } else if (row.type === 110)
            for (const course of this.courses(row))
                values['course' + course] = !!state.activityTeachingRecords?.[row.id]?.includes(course)
        else if (row.type === 150) values.follow = !!entry.follow?.claimed_types?.includes(FOLLOW_TYPE)
        else if (row.type === 350) {
            const range = activityLoginDayRange(this.game.activities, state, row.id, now)
            if (range) values.loginDays = range.count
        }
        if (row.type !== 150)
            for (const { id } of this.rewards(row))
                values['reward' + id] =
                    !!entry.claims?.includes(id) || !!state.repeatEvent?.events?.[row.id]?.claimed_tasks?.includes(id)
        return values
    }
    rewardText(row, reward, index) {
        this.gm.resourceMetadata()
        const [kind, , id, score] = finishConditionLeaves(reward.finishCondition)[0] ?? []
        const course = kind === 61014 && this.tables.get('train_task').find((task) => task.taskid === id),
            survey = kind === 81011 && this.tables.get('game_events_kibo_survey').find((day) => day.id === id)
        const title =
            reward.description ||
            (course ? `${course.taskName} 试用` : survey ? `${survey.name} 达到 ${score} 分` : `第 ${index + 1} 项`)
        const items = parseRewards(reward.rewardShow || reward.reward).map(
            ({ itemtype, itemid, itemnum }) =>
                `${this.gm.resource(itemtype, itemid)?.name ?? `资源 ${itemtype}:${itemid}`} × ${itemnum}`,
        )
        return items.length ? `${title}（${items.join('、')}）` : title
    }
    // Whether the player's current progress reaches the reward, when it can be told.
    reached(state, row, reward, now, facts) {
        try {
            const { complete } = this.game.activities.finishConditionResult(
                reward.finishCondition,
                state,
                row.id,
                undefined,
                now,
                false,
                reward.para,
                facts,
            )
            return complete === true ? ' · 已达成' : complete === false ? ' · 未达成' : ''
        } catch {
            return ''
        }
    }
    fields(state, row, now) {
        const values = this.values(state, row, now),
            fields = [],
            has = (key) => Object.hasOwn(values, key)
        const number = (key, label, min, max) => fields.push({ key, label, type: 'number', min, max })
        const flag = (key, label, group) => fields.push({ key, label, type: 'boolean', ...(group ? { group } : {}) })
        if (has('signDays')) {
            number('signDays', '已签到天数', 0, this.signDays(row))
            number('signClaimed', '已领奖天数', 0, this.signDays(row))
        }
        if (has('loginDays')) number('loginDays', '累计登录天数', 0, this.loginDayLimit(state, row, now))
        if (row.type === 30)
            for (const { id, name, unlockTime } of this.submissions(row))
                flag('submit' + id, `${name}（第 ${unlockTime} 天）`, '提交（勾选为已提交并领奖）')
        if (row.type === 70) {
            const { targets, lastDay } = this.game.activities.ndayModel(row)
            number('targetDay', '已解锁到第几天', 1, lastDay)
            for (const { id, count } of this.tables.get('seven_day_target_reward'))
                flag('total' + id, `已领取完成 ${count} 个目标的总奖励`)
            const options = [option(0, '未完成'), option(1, '已完成，未领取'), option(2, '已领取')]
            for (const { id, day, desc } of targets)
                fields.push({ key: 'target' + id, label: desc, type: 'select', options, group: `第 ${day} 天` })
        }
        if (row.type === 100) {
            if (has('clears')) number('clears', '本期累计通关次数', 0, 0xffffffff)
            const options = [option(0, '未通关'), ...[1, 2, 3].map((stars) => option(stars, `${stars} 星`))]
            for (const [index, level] of this.levels(row).entries())
                fields.push({
                    key: 'stars' + level,
                    label: `第 ${index + 1} 关`,
                    type: 'select',
                    options,
                    group: '关卡最高星数',
                })
        }
        if (row.type === 110)
            for (const course of this.courses(row)) {
                const task = this.tables.get('train_task').find((train) => train.taskid === course)
                flag('course' + course, `${task?.taskName ?? course} 试用已完成`)
            }
        if (has('follow')) flag('follow', '关注奖励已领取')
        const facts = new Map()
        for (const [index, reward] of this.rewards(row).entries())
            if (has('reward' + reward.id))
                flag(
                    'reward' + reward.id,
                    this.rewardText(row, reward, index) + this.reached(state, row, reward, now, facts),
                    REWARDS,
                )
        return { values, fields }
    }
    loginDayLimit(state, row, now) {
        const { maximum } = activityLoginDayRange(this.game.activities, state, row.id, now)
        return Math.min(maximum, 366)
    }
    brief(state, row) {
        const entry = this.entry(state, row),
            rewards = this.rewards(row),
            status = this.game.activities.active(row, state, this.game.clock()) ? '开放中' : '未开放或未解锁'
        const claimed = rewards.filter(({ id }) => entry?.claims?.includes(id)).length
        return {
            key: String(row.id),
            configId: row.id,
            name: row.name || `未命名 · ${row.id}`,
            detail: [
                status,
                ...(this.started(state, row) ? [] : ['没有进度']),
                ...(rewards.length && row.type !== 150 ? [`已领 ${claimed}/${rewards.length} 项奖励`] : []),
            ].join(' · '),
        }
    }
    // Merely opening an activity leaves an entry without any progress.
    started(state, row) {
        const entry = this.entry(state, row) ?? {}
        return !!(
            entry.claims?.length ||
            entry.sign?.count ||
            entry.versionSign?.count ||
            entry.submissions?.length ||
            entry.nday_claims?.length ||
            entry.nday_finished?.length ||
            entry.nday_totals?.length ||
            Object.keys(entry.nday_progress ?? {}).length ||
            entry.follow?.claimed_types?.length ||
            entry.growup ||
            state.activityTeachingRecords?.[row.id]?.length ||
            state.repeatEvent?.events?.[row.id] ||
            Object.values(state.repeatEvent?.levels ?? {}).some((level) => level.event_id === row.id) ||
            Object.values(state.repeatActivityClearProgress?.periods ?? {}).some(
                (period) => period.event_id === row.id,
            ) ||
            (row.type === 350 &&
                Object.values(state.activityLoginDays?.windows ?? {}).some(
                    (window) => window.source?.timeId === row.timelimit,
                ))
        )
    }
    // These two keep caches in the client that only a login rebuilds.
    resettableOnline(row) {
        return ![60, 100].includes(row.type)
    }
    detail(state, row) {
        const { values, fields } = this.fields(state, row, this.game.clock())
        const notes = {
            3: '签到天数为 0 时，玩家今天登录或打开活动会重新签到第 1 天。全部领完后活动会消失，改回后需重新登录才会出现。',
            4: '签到天数为 0 时，玩家今天登录或打开活动会重新签到第 1 天。',
            60: '这里只能改奖励领取状态。重置会清空培养、结局、存档和永久强化，考核排行成绩保留。',
            70: '改为未完成的目标会按玩家的实际进度重新判断，实际已达成的会马上变回已完成。',
            100: '修改关卡星数不会发放首通奖励。在线修改后，玩家重新登录才能完整看到。',
            350: '天数按实际登录累计，改动后今天不会再增加；改为 0 则下次登录从第 1 天算起。',
        }
        return {
            ...this.brief(state, row),
            values,
            fields,
            canEdit: true,
            deleteReason: '',
            deleteLabel: '重置全部进度',
            onlineDelete: this.resettableOnline(row),
            note: [
                '勾选为已领取不会发放奖励，取消勾选后达成条件即可再次领取；已发出的奖励不收回。',
                notes[row.type] ?? '',
            ].join(''),
        }
    }
    requireIdle(state, row) {
        check(row.type !== 60 || !state.cultTrial, '玩家正在进行修行考核，请先让玩家登录并结束考核', 409)
        check(
            row.type !== 100 || state.entrust?.run?.kind !== 'repeat',
            '玩家还在该活动的副本里，请先让玩家登录并离开副本',
            409,
        )
    }
    update(state, row, changes) {
        const now = this.game.clock(),
            { values: before, fields } = this.fields(state, row, now),
            after = { ...before, ...changes }
        for (const field of fields) {
            const value = after[field.key]
            if (value === before[field.key]) continue
            if (field.type === 'boolean') check(typeof value === 'boolean', `「${field.label}」的状态无效`)
            else if (field.type === 'select')
                check(
                    field.options.some((choice) => choice.id === value),
                    `「${field.label}」的状态无效`,
                )
            else check(integer(value, field.min, field.max), `${field.label}应为 ${field.min} 至 ${field.max}`)
        }
        const changed = (key) => Object.hasOwn(changes, key) && after[key] !== before[key]
        const entry = {
            opened: 0,
            claims: [],
            sign: { count: 0, time: 0, reward_count: 0 },
            ...structuredClone(this.entry(state, row) ?? {}),
        }
        if (changed('signDays') || changed('signClaimed')) this.sign(entry, row, before, after, now)
        for (const { id } of row.type === 30 ? this.submissions(row) : [])
            if (changed('submit' + id)) entry.submissions = toggled(entry.submissions ?? [], id, after['submit' + id])
        if (row.type === 70) this.targets(entry, row, after, changed, now)
        if (changed('follow')) {
            const { claimed_types = [], ...follow } = entry.follow ?? {}
            entry.follow = {
                claimed_sdk_ids: [],
                ...follow,
                claimed_click_ids: after.follow ? (follow.claimed_click_ids ?? []) : [],
                claimed_types: toggled(claimed_types, FOLLOW_TYPE, after.follow),
            }
        }
        const claims = this.rewards(row).filter(({ id }) => changed('reward' + id))
        for (const { id } of claims) entry.claims = toggled(entry.claims, id, after['reward' + id])
        const tasks = state.repeatEvent?.events?.[row.id]
        if (claims.length && tasks?.claimed_tasks) {
            const reopened = claims.filter(({ id }) => !after['reward' + id]).map(({ id }) => id)
            const claimed_tasks = tasks.claimed_tasks.filter((id) => !reopened.includes(id))
            state.repeatEvent = {
                ...state.repeatEvent,
                events: { ...state.repeatEvent.events, [row.id]: { ...tasks, claimed_tasks } },
            }
        }
        const levels = this.levels(row).filter((level) => changed('stars' + level))
        if (levels.length) {
            this.requireIdle(state, row)
            for (const level of levels) this.stars(state, row, level, after['stars' + level])
        }
        if (changed('clears')) this.clears(state, row, after.clears, now)
        for (const course of row.type === 110 ? this.courses(row) : [])
            if (changed('course' + course))
                state.activityTeachingRecords = {
                    ...state.activityTeachingRecords,
                    [row.id]: toggled(state.activityTeachingRecords?.[row.id] ?? [], course, after['course' + course]),
                }
        if (changed('loginDays')) setActivityLoginDays(this.game.activities, state, row.id, after.loginDays, now)
        state.activities = { ...state.activities, [row.id]: entry }
    }
    sign(entry, row, before, after, now) {
        const count = after.signDays,
            claimed = after.signClaimed
        check(claimed <= count, '已领奖天数不能超过已签到天数')
        const saved = row.type === 3 ? entry.sign : entry.versionSign,
            time = !count ? 0 : count === before.signDays && saved?.time ? saved.time : now
        // The receipts only have to cover the claimed days without a gap.
        if (row.type === 3)
            entry.sign = {
                count,
                time,
                reward_count: claimed,
                hidden: false,
                claimedBeforeTracking: claimed,
                claims: [],
            }
        else
            entry.versionSign = {
                version: 1,
                count,
                time,
                reward_count: claimed,
                claims: claimed ? [{ from: 1, to: claimed, time, key: null }] : [],
            }
    }
    targets(entry, row, after, changed, now) {
        if (changed('targetDay')) entry.opened = now - (after.targetDay - 1) * DAY
        const progress = { ...entry.nday_progress }
        let finished = entry.nday_finished ?? [],
            claimed = entry.nday_claims ?? []
        for (const { id, param } of this.game.activities.ndayModel(row).targets) {
            if (!changed('target' + id)) continue
            const state = after['target' + id]
            finished = toggled(finished, id, state > 0)
            claimed = toggled(claimed, id, state === 2)
            if (state) progress[id] = Math.max(progress[id] ?? 0, param)
            else delete progress[id]
        }
        let totals = entry.nday_totals ?? []
        for (const { id } of this.tables.get('seven_day_target_reward'))
            totals = toggled(totals, id, after['total' + id])
        Object.assign(entry, {
            nday_progress: progress,
            nday_finished: finished,
            nday_claims: claimed,
            nday_totals: totals,
        })
    }
    stars(state, row, level, count) {
        const key = row.id + ':' + level,
            levels = { ...state.repeatEvent?.levels }
        if (!count) delete levels[key]
        else {
            const old = levels[key],
                mode = old?.mode_save_data?.find((saved) => saved.mode === 1),
                best_mask = (1 << count) - 1
            levels[key] = {
                public_data: {},
                ...old,
                event_id: row.id,
                level_id: level,
                mode_save_data: [
                    ...(old?.mode_save_data ?? []).filter((saved) => saved.mode !== 1),
                    {
                        ...mode,
                        mode: 1,
                        win_count: mode?.win_count || 1,
                        star_count: best_mask,
                        star_progress: { version: 1, best_count: count, best_mask },
                    },
                ],
            }
        }
        state.repeatEvent = { ...state.repeatEvent, levels }
    }
    clears(state, row, total, now) {
        const { key, window, saved } = this.period(state, row, now),
            counts = { ...saved?.counts },
            current = Object.values(counts).reduce((sum, count) => sum + count, saved?.captured_total ?? 0),
            [first] = this.levels(row)
        // The activity only reads the sum, so more clears go to the first level.
        const next =
            total >= current ? { ...counts, [first]: (counts[first] ?? 0) + total - current } : { [first]: total }
        state.repeatActivityClearProgress = {
            version: 1,
            owner_id: state.player.basic_info.id,
            ...state.repeatActivityClearProgress,
            periods: {
                ...state.repeatActivityClearProgress?.periods,
                [key]: {
                    event_id: row.id,
                    start_time: window.start_time,
                    last_source_revision: repeatClearRevision(state),
                    ...(total >= current && saved?.captured_total ? { captured_total: saved.captured_total } : {}),
                    counts: next,
                },
            },
        }
    }
    reset(state, row) {
        this.requireIdle(state, row)
        const entry = this.entry(state, row),
            activities = without(state.activities, (key) => key === String(row.id))
        if (row.type === 60 && entry) {
            // Old run identities stay reserved: rankings and trials refer to them.
            const last = structuredClone(entry)
            permanentRunGuid(last, state.player.basic_info.id)
            activities[row.id] = {
                opened: 0,
                claims: [],
                sign: { count: 0, time: 0, reward_count: 0 },
                nextGrowupGuid: last.nextGrowupGuid,
            }
        }
        state.activities = activities
        if (state.activityTeachingRecords)
            state.activityTeachingRecords = without(state.activityTeachingRecords, (key) => key === String(row.id))
        if (row.type === 100 && state.repeatEvent)
            state.repeatEvent = {
                ...state.repeatEvent,
                events: without(state.repeatEvent.events, (key) => key === String(row.id)),
                levels: without(state.repeatEvent.levels, (_, level) => level.event_id === row.id),
            }
        if (row.type === 100 && state.repeatActivityClearProgress)
            state.repeatActivityClearProgress = {
                ...state.repeatActivityClearProgress,
                periods: without(state.repeatActivityClearProgress.periods, (_, period) => period.event_id === row.id),
            }
        if (row.type === 350 && state.activityLoginDays)
            state.activityLoginDays = {
                ...state.activityLoginDays,
                windows: without(
                    state.activityLoginDays.windows,
                    (_, window) => window.source?.timeId === row.timelimit,
                ),
            }
    }
    publish(context, row) {
        this.game.activities.notify(context, true)
        if (row.type !== 100) return
        const { activityCatalog: catalog, state, tables, now } = context
        context.pushBefore('CSProtoRepeatEventSync', repeatSnapshot(state, catalog, now))
        context.pushBefore('CSProtoRepeatEventTaskModify', repeatTaskSnapshot(tables, state, catalog, now))
    }
}
