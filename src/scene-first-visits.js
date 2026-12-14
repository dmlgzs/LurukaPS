import { markAchievementSource } from './dirty-rows.js'
const positive = (value) => Number.isSafeInteger(value) && value > 0,
    record = (value) => value && typeof value === 'object' && !Array.isArray(value),
    warned = new Set()

function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[scene-first-visit] ' + JSON.stringify({ reason, action: 'preserve-optional-history' }))
    } catch {
        // Optional statistics must not prevent scene presentation from completing.
    }
}

function history(state) {
    const saved = state.sceneFirstVisits
    if (saved === undefined) return { version: 1, maps: {} }
    if (
        !record(saved) ||
        saved.version !== 1 ||
        !record(saved.maps) ||
        Object.entries(saved.maps).some(
            ([map, time]) => !/^[1-9]\d*$/.test(map) || !positive(Number(map)) || !positive(time),
        )
    ) {
        diagnose('unsupported-or-malformed-history')
        return null
    }
    return saved
}

export function recordSceneFirstVisit(tables, state, now) {
    const map = state.world?.map_id
    if (!positive(map) || !positive(now) || !tables.find('world_city', map)) {
        diagnose('unavailable-current-scene-or-clock')
        return false
    }
    const saved = history(state)
    if (!saved || saved.maps[map] !== undefined) return false
    // MapLoadFinish reports completed presentation of the server's current map.
    // Do not infer visits from pending transfers, coordinates or the return stack.
    markAchievementSource(state, 'first-scene-visit')
    state.sceneFirstVisits = { ...saved, maps: { ...saved.maps, [map]: now } }
    return true
}

export function sceneFirstVisitRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15092 &&
        positive(tokens[1]) &&
        !!tables.find('world_city', tokens[1])
    )
}

export function sceneFirstVisitValue(tables, state, tokens) {
    if (!sceneFirstVisitRule(tables, tokens)) return null
    const saved = history(state)
    return saved ? (saved.maps[tokens[1]] !== undefined ? 1 : 0) : null
}
