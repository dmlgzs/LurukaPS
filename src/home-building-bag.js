import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// 6203 carries inventory counts copied from the UI. Only the slot and
// requested tier are preferences. Never write those counts to inventory.
export function savedShortcut(bar, previous) {
    const type = bar.type
    const entries = bar.build_bag_item ?? []
    const ids = bar.item_id ?? []
    ensure(entries.length <= 64 && ids.length <= 64, 'Too many shortcut slots', ErrorCode.ShortcutBarArgInvalid)
    if (type !== 1) return { type, item_id: ids }
    const typed = !ids.length && entries.length > 0
    const item_id = typed ? entries.map((item) => item.buildid ?? 0) : ids
    const source = typed ? entries : previous?.build_bag_item
    if (!source?.length) return { type, item_id }
    // 1.0 swaps IDs without sending tiers. Match unchanged cells first,
    // then transfer only a uniquely identifiable move of a given building.
    const moved = new Map()
    if (!typed) {
        const targets = new Set()
        for (const [i, id] of previous.item_id.entries()) {
            if (id <= 0 || item_id[i] === id) continue
            moved.set(id, moved.has(id) ? null : source[i])
        }
        for (const [i, id] of item_id.entries()) {
            if (id <= 0 || previous.item_id[i] === id) continue
            if (targets.has(id)) moved.delete(id)
            targets.add(id)
        }
    }
    const build_bag_item = item_id.map((id, i) => {
        const pref = typed || previous.item_id[i] === id ? source[i] : moved.get(id)
        return id > 0 && pref?.buildid === id && pref.level > 0 ? { buildid: id, level: pref.level } : {}
    })
    return { type, item_id, build_bag_item }
}

// 1.0 reports only stored levels. A 1.1 capture can provide that same
// evidence in the unused column of each building tier.
export function capturedBuildingLevels(row) {
    if (row.level_counts?.length || !row.build_bag_item?.length) return row
    const items = row.build_bag_item
    if (!items.every((item) => item.buildid === row.build_id)) return row
    return {
        ...row,
        level_counts: items
            .filter((item) => item.unused_num > 0)
            .map((item) => ({ level: item.level, count: item.unused_num })),
    }
}

// Called only on a fresh 6102 projection, after retired IDs are hidden.
// Reuse the already computed level_counts and actual placed levels.
export function withBuildingItems(tables, payload) {
    const stock = new Map()
    for (const row of payload.builds) {
        const buildid = row.build_id
        const items = row.level_counts.map(({ level, count }) => ({ buildid, level, unused_num: count, used_num: 0 }))
        row.build_bag_item = items
        stock.set(buildid, { items, remaining: row.used_num })
    }
    function placed(id, level, n) {
        const entry = stock.get(id)
        if (!entry?.remaining) return
        let item = entry.items.find((item) => item.level === level)
        if (!item) {
            item = { buildid: id, level, unused_num: 0, used_num: 0 }
            entry.items.push(item)
        }
        item.used_num += n
        entry.remaining -= n
    }
    for (const build of payload.home_builds) if (build.build_level) placed(build.build_id, build.build_level, 1)
    for (const [id, entry] of stock) {
        if (entry.remaining) placed(id, tables.find('home_building', id).level, entry.remaining)
        if (entry.items.length > 1) entry.items.sort((a, b) => a.level - b.level)
    }
    for (const bar of payload.shortcut_bars) {
        if (bar.type !== 1) continue
        const preferences = bar.build_bag_item
        bar.build_bag_item = bar.item_id.map((id, i) => {
            if (id <= 0) return {}
            const items = stock.get(id)?.items
            const pref = preferences?.[i]
            const level = pref?.buildid === id ? pref.level : undefined
            // Old shortcuts carry no tier. Match the existing placement
            // default: highest available stored level.
            return (
                items?.find((row) => row.level === level) ??
                items?.findLast((row) => row.unused_num > 0) ??
                items?.at(-1) ?? {
                    buildid: id,
                    level: tables.find('home_building', id).level,
                    unused_num: 0,
                    used_num: 0,
                }
            )
        })
    }
    return payload
}
