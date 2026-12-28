import { sameData } from './plain-data.js'

// 5008 merges instances by GUID, then removes del_pos. The story list is
// append-only on the client, so it belongs to the separate login projection.
export function soulBagDelta(previous, current) {
    const before = previous.soulessences ?? []
    const after = current.soulessences
    const soulessences = []
    // For in-place edits and appends, skip building a full inventory index.
    let i = 0
    while (i < before.length && i < after.length && before[i].guid === after[i].guid) {
        if (!sameData(before[i], after[i])) soulessences.push(after[i])
        i++
    }
    if (i === before.length) {
        for (; i < after.length; i++) soulessences.push(after[i])
        if (soulessences.length) return { soulessences }
        return
    }
    const remaining = new Map()
    for (let j = i; j < before.length; j++) remaining.set(before[j].guid, before[j])
    for (; i < after.length; i++) {
        const row = after[i]
        if (!sameData(remaining.get(row.guid), row)) soulessences.push(row)
        remaining.delete(row.guid)
    }
    if (soulessences.length || remaining.size) return { soulessences, del_pos: [...remaining.keys()] }
}

// Wire advance is one-based. Client UI and skill lookup both subtract one.
export function repairSoulEssenceStars(state) {
    for (const item of state.player.soulessence_infos.soulessences) {
        if (item.advance === undefined || item.advance === 0) item.advance = 1
    }
}
export function soulEssenceGrade(item) {
    return Math.max(0, (item.advance ?? 1) - 1)
}
