import { repeatClearActivityLevels } from './repeat-event-progress.js'
import { repeatStarCount } from './repeat-star-progress.js'
import { sameFinishConditionLeaf } from './finish-condition-engine.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff

// SyncRepeatEventData clears the level dictionary. LevelModify changes one
// level and only replaces the shared bonus record if the field is present.
export function capturedRepeatEvent(tables, calendar, login, at, skipped) {
    const records = new Map()
    let extra
    for (const { name, data } of login) {
        if (name === 'CSProtoRepeatEventSync') {
            records.clear()
            extra = data.extra_reward_data
            for (const row of data.finished_level_data ?? []) records.set(row.level_id, row)
        } else if (name === 'CSProtoRepeatEventLevelModify') {
            if (data.level_data) records.set(data.level_data.level_id, data.level_data)
            if (data.extra_reward_data) extra = data.extra_reward_data
        }
    }
    if (!records.size && !extra) return
    const levels = {},
        events = {}
    const day = uint(at) && at > 0 ? calendar.day(at) : undefined
    const validEvent = (id) => (uint(id) && id ? repeatClearActivityLevels(tables, id) : null)
    const shared = extra && validEvent(extra.event_id) && uint(extra.daily_count ?? 0) && uint(extra.last_time ?? 0)
    if (shared && extra.daily_count && extra.last_time && day === calendar.day(extra.last_time)) {
        // The shared balance has no level attribution. Keep it separate from
        // shares earned locally after import, never invent a chest receipt.
        events[extra.event_id] = { capturedExtra: { daily_count: extra.daily_count, last_time: extra.last_time } }
    } else if (extra?.daily_count && (!shared || !extra.last_time || day === undefined)) {
        skipped.push('活动副本额外奖励次数（无法核对活动或领取时间）')
    }
    for (const row of records.values()) {
        const modes = row.mode_save_data ?? []
        const count = row.public_data?.daily_count ?? 0
        if (
            !validEvent(row.event_id)?.includes(row.level_id) ||
            !uint(count) ||
            modes.length > 1 ||
            modes.some(
                (m) => m.mode !== 1 || !uint(m.star_count ?? 0) || (m.star_count ?? 0) > 7 || !uint(m.win_count ?? 0),
            )
        ) {
            skipped.push(`活动副本关卡 ${row.level_id}（无法核对当前关卡或模式）`)
            continue
        }
        levels[row.event_id + ':' + row.level_id] = {
            ...row,
            ...(count && day !== undefined ? { victoryDay: day } : {}),
            mode_save_data: modes.map((mode) => {
                const saved = { ...mode }
                if (shared && extra.event_id === row.event_id) {
                    // These two deprecated fields can describe the same wins.
                    delete saved.bonus_reward_daily_count
                    delete saved.bonus_reward_fetch_time
                }
                const mask = mode.star_count ?? 0
                if (mode.win_count)
                    saved.star_progress = { version: 1, best_count: repeatStarCount(mask), best_mask: mask }
                return saved
            }),
        }
    }
    if (Object.keys(levels).length || Object.keys(events).length) return { repeatEvent: { levels, events } }
}

// Both UI pages settle the same game_events_reward IDs. Preserve explicit
// receipts even when the other page is absent or has not refreshed yet.
export function restoreCapturedRepeatTasks(catalog, state, login, at, skipped) {
    const tasks = new Map(),
        rewards = new Map(),
        starts = new Map(),
        claimed = new Set()
    function observe(target, eventId, id, value, status) {
        const config = catalog.rewardById.get(id)
        if (!config || config.groupId !== eventId || !uint(value) || ![0, 1, 2].includes(status)) return
        if (status === 2) claimed.add(id)
        target.set(id, { value, status })
    }
    for (const { name, data } of login) {
        if (name === 'CSProtoActivitySync') {
            for (const conf of data.confs ?? []) starts.set(conf.activity_id, conf.start_time ?? 0)
            for (const event of data.activitys ?? [])
                for (const row of event.rewards ?? []) observe(rewards, event.id, row.id, row.val ?? 0, row.state ?? 0)
        }
        if (name !== 'CSProtoRepeatEventTaskSync' && name !== 'CSProtoRepeatEventTaskModify') continue
        if (name === 'CSProtoRepeatEventTaskSync') tasks.clear()
        for (const row of data.finished_task_data ?? [])
            observe(tasks, row.event_id, row.task_id, row.value ?? 0, row.status ?? 0)
    }
    for (const event of catalog.rows) {
        if (event.type !== 100 || event.loopType !== 0) continue
        let clears = 0
        for (const row of catalog.rewardsByGroup.get(event.id) ?? []) {
            if (claimed.has(row.id)) {
                const entry = catalog.entry(state, event.id)
                if (!entry.claims.includes(row.id)) entry.claims.push(row.id)
            }
            // Tiers all report the same aggregate, capped at their thresholds.
            // Do not infer wins per level, stars, season tasks or prior drops.
            if (!sameFinishConditionLeaf(row.finishCondition, [81000, 0, 0, row.para])) continue
            for (const item of [tasks.get(row.id), rewards.get(row.id)]) {
                if (!item) continue
                const reached = item.value >= row.para
                if (reached !== Boolean(item.status)) continue
                clears = Math.max(clears, Math.min(row.para, item.value))
            }
        }
        if (!clears) continue
        const window = uint(at) && at ? catalog.window(event, at) : undefined
        if (
            !window ||
            at < window.start_time ||
            at > window.end_time ||
            (starts.has(event.id) && starts.get(event.id) !== window.start_time) ||
            !repeatClearActivityLevels(catalog.external, event.id)
        ) {
            skipped.push(`活动副本 ${event.id} 累计通关（无法核对活动周期）`)
            continue
        }
        const ledger = (state.repeatActivityClearProgress ??= {
            version: 1,
            owner_id: state.player.basic_info.id,
            periods: {},
        })
        ledger.periods[event.id + ':' + window.start_time] = {
            event_id: event.id,
            start_time: window.start_time,
            last_source_revision: 0,
            counts: {},
            captured_total: clears,
        }
    }
}
