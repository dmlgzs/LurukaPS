import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const curves = new WeakMap()
function curve(tables, area) {
    let cache = curves.get(tables)
    if (!cache) curves.set(tables, (cache = new Map()))
    if (cache.has(area.Id)) return cache.get(area.Id)
    const rows = tables
        .get('kibo_duel_area_level')
        .filter((row) => row.areaType === area.Id)
        .sort((a, b) => a.level - b.level)
    ensure(
        positive(area.Id) &&
            positive(area.currencyId) &&
            rows.length > 0 &&
            rows.every(
                (row, index) =>
                    row.level === index + 1 &&
                    uint(row.exp) &&
                    (index === rows.length - 1 || row.exp > 0) &&
                    uint(row.taskId) &&
                    (!row.taskId || tables.find('task', row.taskId)),
            ),
        'Invalid duel area level progression configuration',
        ErrorCode.GameConfig,
    )
    cache.set(area.Id, rows)
    return rows
}
function records(state) {
    ensure(
        state.kiboDuelAreas === undefined || object(state.kiboDuelAreas),
        'Invalid saved duel area storage',
        ErrorCode.GameConfig,
    )
    return state.kiboDuelAreas ?? {}
}
// PetDuelAreaInfoData.UpdateServerData always marks level one received.
// An omitted repeated field is an empty list in the client's 10740 decoder.
export function duelAreaClaims(area) {
    const levels = area.got_lvl_reward
    if (levels === undefined) return [1]
    ensure(Array.isArray(levels) && levels.every(positive), 'Invalid saved duel area claims', ErrorCode.GameConfig)
    return [...new Set([1, ...levels])]
}
function areaInfo(record, area) {
    ensure(
        object(record) && record.id === area.Id && positive(record.lvl) && uint(record.exp),
        'Invalid saved duel area level or experience',
        ErrorCode.GameConfig,
    )
    return { ...record }
}
function gateFinished(state, taskId) {
    const active = state.tasks ?? [],
        completed = state.taskRecords ?? []
    ensure(Array.isArray(active) && Array.isArray(completed), 'Invalid duel area gate task state', ErrorCode.GameConfig)
    // Current TaskStore.IsFinishTask0601c699 returns false while the task
    // remains active, even if a retained completion ID also exists.
    if (active.some((task) => task.task_id === taskId)) return false
    const matches = completed.filter((row) => row.task_id === taskId)
    ensure(
        matches.length <= 1 && matches.every((row) => uint(row.count)),
        'Invalid duel area gate completion receipt',
        ErrorCode.GameConfig,
    )
    return matches.length === 1 && matches[0].count > 0
}
function advance(tables, state, area, info) {
    const levels = curve(tables, area),
        maximum = levels.at(-1).level
    ensure(
        levels.some((row) => row.level === info.lvl),
        'Saved duel area level is outside the current progression curve',
        ErrorCode.GameConfig,
    )
    // Preserve valid earned higher stages and max-level overflow.
    // This never revisits a historical gate or rolls a saved level back.
    while (info.lvl < maximum) {
        const current = levels[info.lvl - 1]
        if (info.exp < current.exp || (current.taskId && !gateFinished(state, current.taskId))) break
        info.exp -= current.exp
        info.lvl++
    }
    return info
}
function withMirror(player, currencyId, exp) {
    ensure(
        object(player) && object(player.attr_infos) && Array.isArray(player.attr_infos.attrs),
        'Duel area currency mirror is unavailable',
        ErrorCode.GameConfig,
    )
    const matches = player.attr_infos.attrs.filter((row) => row.attr_id === currencyId)
    ensure(matches.length <= 1, 'Duplicate duel area currency mirror', ErrorCode.GameConfig)
    const attrs = player.attr_infos.attrs.map((row) =>
        row.attr_id === currencyId ? { ...row, attr_val: String(exp) } : { ...row },
    )
    if (!matches.length) attrs.push({ attr_id: currencyId, attr_val: String(exp) })
    return { ...player, attr_infos: { ...player.attr_infos, attrs } }
}

export function creditDuelAreaExperience(tables, state, currencyId, amount) {
    const area = tables.get('kibo_duel_area_type').find((row) => row.currencyId === currencyId)
    if (!area) return false
    ensure(positive(amount), 'Invalid duel area experience', ErrorCode.GameConfig)
    const areas = records(state),
        previous = areas[area.Id],
        info = previous === undefined ? { id: area.Id, lvl: 1, exp: 0, got_lvl_reward: [1] } : areaInfo(previous, area)
    ensure(uint(info.exp + amount), 'Duel area experience overflow', ErrorCode.GameConfig)
    info.exp += amount
    advance(tables, state, area, info)
    const player = withMirror(state.player, area.currencyId, info.exp)
    state.kiboDuelAreas = { ...areas, [area.Id]: info }
    state.player = player
    return true
}

// Release only already-banked XP after a configured current-row gate is
// finished. No added experience, retroactive rollback, rewards or financial spend.
export function reconcileDuelAreaLevels(tables, state) {
    const areas = records(state),
        changed = []
    let next = areas,
        player = state.player
    for (const area of tables.get('kibo_duel_area_type')) {
        if (areas[area.Id] === undefined) continue
        const info = areaInfo(areas[area.Id], area),
            before = info.lvl
        advance(tables, state, area, info)
        if (info.lvl === before) continue
        next = { ...next, [area.Id]: info }
        player = withMirror(player, area.currencyId, info.exp)
        changed.push({ id: area.Id, currencyId: area.currencyId, lvl: info.lvl, exp: info.exp })
    }
    if (changed.length) {
        state.kiboDuelAreas = next
        state.player = player
    }
    return changed
}
