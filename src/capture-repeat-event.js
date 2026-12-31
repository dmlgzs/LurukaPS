import { repeatClearActivityLevels } from './repeat-event-progress.js'
import { repeatStarCount } from './repeat-star-progress.js'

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
