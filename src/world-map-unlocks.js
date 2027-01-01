import { parseFinishCondition } from './finish-condition-parser.js'
import { compileConditionExpression, evaluateConditionExpression } from './condition-expression.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { readDraftField } from './dirty-rows.js'

const cache = new WeakMap()
export const worldMapProjection = Symbol('worldMapUnlocks')

function catalogue(tables) {
    if (cache.has(tables)) return cache.get(tables)
    const maps = new Map()
    for (const area of tables.get('area')) {
        if (area.exploreMap !== 1) continue
        const city = tables.find('world_city', area.sceneId)
        if (!city) continue
        // Current area rules are direct. The newer 2554 condition refers back
        // to world_city and must never be evaluated recursively.
        const text = city.WorldMapUnlock ?? area.unlockCondition
        if (!text) {
            maps.set(area.sceneId, true)
            continue
        }
        const rule = compileConditionExpression(parseFinishCondition(text), ([id, ...args]) => {
            const count = id === 12045 ? 2 : [2004, 2007].includes(id) ? 1 : 0
            return count && args.length === count && args.every((v) => v > 0) ? { target: 1 } : null
        })
        if (!rule) console.warn('[world-map] Unsupported unlock condition', area.sceneId, text)
        maps.set(area.sceneId, rule)
    }
    cache.set(tables, maps)
    return maps
}

// MapUnlockCond compares the requested flag to the same set as 9123.
// Missing maps cannot satisfy even a negative check on this server.
export function worldMapUnlocked(tables, state, id, expected = 1) {
    return matchesMapUnlock(tables, state, id, expected, state.world?.unlockAllMaps)
}

// A GM map override controls visibility but does not prove exploration.
export function earnedWorldMapUnlock(tables, state, id) {
    return matchesMapUnlock(tables, state, id, 1, false)
}

function matchesMapUnlock(tables, state, id, expected, override) {
    if (!tables || (expected !== 0 && expected !== 1)) return false
    const rule = catalogue(tables).get(id)
    if (!rule) return false
    if (override || rule === true) return expected === 1
    return (
        evaluateConditionExpression(
            rule,
            ({ tokens: [kind, a, b] }) => {
                if (kind === 2004) return Number(readDraftField(state.player, 'basic_info').lv >= a)
                if (kind === 2007)
                    return Number(
                        (readDraftField(state, 'taskRecords') ?? []).some((row) => row.task_id === a && row.count > 0),
                    )
                return Number(taskNodeFinishedCurrentAttempt(state, a, b))
            },
            { readAll: false },
        ).complete ===
        (expected === 1)
    )
}

// 9123 is a presentation snapshot only. It never activates a world point.
export function syncWorldMapUnlocks(tables, state, previous, stage, push) {
    const map_ids = []
    for (const id of catalogue(tables).keys()) if (worldMapUnlocked(tables, state, id)) map_ids.push(id)
    if (map_ids.length === (previous?.length ?? 0) && map_ids.every((id, i) => id === previous[i])) return
    push('CSProtoWorldMapUnlockSync', { is_full: true, map_ids })
    stage(worldMapProjection, map_ids)
}
