import { activityPermanent, activityWindow, activityTableWindow } from './activity-access.js'
import { AdminMailError } from './admin-mail.js'
import { openingSetting } from './opening-settings.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
export const openingKinds = { activity: '活动', gacha: '卡池' }

function status({ enabled, start, end }, now) {
    if (!enabled) return 'disabled'
    return now < start ? 'pending' : now > end ? 'expired' : 'active'
}
// `resettable` tells whether an activity stores progress of its own.
export function openingList(game, kind, now, resettable = () => false) {
    const { tables, activities, gacha } = game
    const rows =
        kind === 'gacha'
            ? gacha.openings().map(({ id, name, permanent, window, defaults }) => ({
                  id,
                  name,
                  permanent,
                  window,
                  defaults: { start: defaults.start, end: defaults.end, enabled: !defaults.closed },
              }))
            : // A card with an unavailable guide is never published, whatever its times.
              activities.rows
                  .filter((row) => !activities.guideIssues.has(row.id))
                  .map((row) => {
                      const range = ({ start_time: start, end_time: end }) => ({ start, end })
                      return {
                          id: row.id,
                          name: row.name,
                          permanent: activityPermanent(row),
                          window: range(activityWindow(tables, row, now)),
                          defaults: { ...range(activityTableWindow(tables, row, now)), enabled: true },
                      }
                  })
    return rows.map(({ id, name, permanent, window, defaults }) => {
        const setting = openingSetting(tables, kind, id),
            enabled = setting?.enabled ?? defaults.enabled
        return {
            kind,
            id,
            name: name || `未命名 · ${id}`,
            permanent,
            enabled,
            startsAt: (!permanent && setting?.starts_at) || 0,
            endsAt: (!permanent && setting?.ends_at) || 0,
            revision: setting?.revision ?? 0,
            custom: !!setting,
            resettable: kind === 'activity' && resettable(id),
            status: status({ enabled, start: window.start, end: window.end }, now),
            defaults,
        }
    })
}
export function parseOpening(input, current) {
    check(input && typeof input === 'object' && !Array.isArray(input), '开放设置格式无效')
    const { enabled, startsAt = 0, endsAt = 0 } = input
    check(typeof enabled === 'boolean', '开启状态无效')
    check(uint(startsAt) && uint(endsAt), '开启或关闭时间无效')
    check(
        !current.permanent || (!startsAt && !endsAt),
        `永久开放的${openingKinds[current.kind]}不能设置自动开启或关闭时间`,
    )
    const start = startsAt || current.defaults.start,
        end = endsAt || current.defaults.end
    check(!startsAt || !endsAt || endsAt > startsAt, '自动关闭时间必须晚于自动开启时间')
    check(end > start || !current.defaults.end, '与默认的开放时间冲突，请同时填写自动开启和自动关闭时间')
    return { enabled, starts_at: startsAt, ends_at: endsAt }
}
