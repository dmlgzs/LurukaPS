import policy from '../configs/activity-policy.json' with { type: 'json' }
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// TDGameEventsDoubleDropTable.GetDoubleTypeByEntrust uses 0 for main
// commissions and the material tab's tagId for material dungeons.
export function doubleDropRules(tables, events) {
    const rules = new Map()
    for (const event of events) {
        if (event.type !== 40) continue
        const row = tables.find('game_events_double_drop', event.id)
        if (!row || row.RefreshType !== 1 || row.param !== 2 || row.entrustTypeid || row.materialTypeid) continue
        const types = String(row.Type).split('|').map(Number)
        const caps = String(row.upTimeEach).split('|').map(Number)
        if (
            !row.Type ||
            types.length !== caps.length ||
            new Set(types).size !== types.length ||
            !types.every((type) => [0, 1].includes(type)) ||
            !caps.every((n) => Number.isSafeInteger(n) && n > 0)
        )
            continue
        rules.set(event.id, { event, limits: new Map(types.map((type, i) => [type, caps[i]])) })
    }
    return rules
}

function usage(entry, day) {
    const saved = entry?.doubleDrop
    return saved?.day === day ? saved.used : undefined
}

// GameEventData_DoubleDrop.PopulateEventData merges a non-empty list by
// type, clears on empty data and ignores a missing Activity.data envelope.
export function capturedDoubleDrop(catalog, row, previous, at, skipped) {
    const rule = catalog.doubleDrops.get(row.id)
    if (!rule) return
    if (!row.data) return previous?.doubleDrop
    const updates = row.data.double_drop?.data
    if (!updates?.length) return
    const day = catalog.day(at)
    const used = { ...usage(previous, day) }
    for (const update of updates) {
        const id = update.id ?? 0,
            times = update.times ?? 0
        if (!rule.limits.has(id) || !Number.isSafeInteger(times) || times < 0) {
            skipped.push(`双倍掉落活动 ${row.id}（类别或已用次数无效）`)
            continue
        }
        used[id] = Math.min(times, rule.limits.get(id))
    }
    if (Object.keys(used).length) return { day, used }
}

// The receiver only clears the old dictionary for an empty list. Send
// every configured category including zeros on rollover and partial updates.
export function doubleDropSnapshot(catalog, entry, rule, now) {
    const used = usage(entry, catalog.day(now))
    return {
        reset_time: String(catalog.nextDayAt(now)),
        data: [...rule.limits.keys()].map((id) => ({ id, times: used?.[id] ?? 0 })),
    }
}

export function spendDoubleDrop(c, run, costs, times) {
    const catalog = c.activityCatalog
    if (
        !catalog?.doubleDrops?.size ||
        c.state.sharedTeamRun ||
        !policy.doubleDrop.paidStaminaOnly ||
        policy.doubleDrop.extraRoll !== 'independent' ||
        !costs.some((r) => r.itemtype === 10 && r.itemid === 3 && r.itemnum > 0)
    )
        return 0
    let type = 0
    if (run.kind === 'material') {
        const material = c.tables.find('dungeon_material', run.entrust_id)
        type = c.tables.find('dungeon_material_type', material?.type)?.tagId
        if (type !== 1) return 0
    } else if ((run.kind ?? 'entrust') !== 'entrust') return 0
    const day = catalog.day(c.now)
    for (const { event, limits } of catalog.doubleDrops.values()) {
        const limit = limits.get(type)
        if (
            !limit ||
            catalog.guideIssues.has(event.id) ||
            catalog.rewardCardClosed(c.state, event.id) ||
            !catalog.active(event, c.state, c.now)
        )
            continue
        const old = usage(readDraftField(c.state, 'activities')?.[event.id], day)
        const used = old?.[type] ?? 0
        ensure(Number.isSafeInteger(used) && used >= 0, 'Invalid double drop count', ErrorCode.ActivityDataNone)
        const extra = Math.min(times, limit - used)
        if (extra <= 0) continue
        catalog.entry(c.state, event.id).doubleDrop = { day, used: { ...old, [type]: used + extra } }
        catalog.notifyOne(c, event)
        return extra
    }
    return 0
}
