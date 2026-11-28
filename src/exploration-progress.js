import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const catalogs = new WeakMap()
function catalog(tables) {
    if (!catalogs.has(tables)) {
        const missions = new Map(),
            curves = new Map()
        for (const row of tables.get('explore')) {
            valid(
                uint(row.id) &&
                    row.id > 0 &&
                    !missions.has(row.id) &&
                    uint(row.regionid) &&
                    row.regionid > 0 &&
                    uint(row.exploreexp),
                'Invalid exploration mission definition',
            )
            missions.set(row.id, row)
        }
        for (const row of tables.get('explore_map_reward')) {
            if (!curves.has(row.mapId)) curves.set(row.mapId, [])
            curves.get(row.mapId).push(row)
        }
        for (const curve of curves.values()) {
            curve.sort((a, b) => a.exploreLevel - b.exploreLevel)
            valid(
                curve.every((row, i) => row.exploreLevel === i + 1 && uint(row.levelUpExp) && row.levelUpExp > 0),
                'Invalid current exploration level curve',
            )
        }
        catalogs.set(tables, { missions, curves })
    }
    return catalogs.get(tables)
}

// A qualified producer supplies completion facts, never experience amounts.
// The one shared terminal receipt prevents repeat/relogin credit across sources.
export function completeExplorationMissions(tables, state, now, completed) {
    valid(uint(now) && Array.isArray(completed), 'Invalid exploration completion input')
    const source = catalog(tables),
        previous = state.exploration ?? { map_info: [], mission_info: [] }
    valid(Array.isArray(previous.map_info) && Array.isArray(previous.mission_info), 'Invalid exploration lists')
    const exploration = structuredClone(previous),
        maps = new Map(),
        missions = new Map(),
        changedMaps = new Set(),
        changedMissions = [],
        observed = new Set()
    for (const row of exploration.map_info) {
        valid(
            uint(row.map_id) &&
                row.map_id > 0 &&
                !maps.has(row.map_id) &&
                uint(row.lv) &&
                uint(row.exp) &&
                Array.isArray(row.rewards ?? []) &&
                (row.rewards ?? []).every(uint),
            'Invalid saved exploration map',
        )
        maps.set(row.map_id, row)
    }
    for (const row of exploration.mission_info) {
        valid(
            uint(row.exploration_id) &&
                row.exploration_id > 0 &&
                !missions.has(row.exploration_id) &&
                uint(row.num ?? 0) &&
                typeof (row.complete ?? false) === 'boolean',
            'Invalid saved exploration mission',
        )
        missions.set(row.exploration_id, row)
    }
    for (const { id, num } of completed) {
        const goal = source.missions.get(id)
        valid(goal && uint(num) && num > 0 && !observed.has(id), 'Invalid exploration completion fact')
        observed.add(id)
        if (missions.get(id)?.complete) continue
        const curve = source.curves.get(goal.regionid)
        valid(curve?.length, 'Exploration map curve is unavailable')
        let map = maps.get(goal.regionid)
        if (!map) {
            map = { map_id: goal.regionid, lv: 0, exp: 0, time: now, rewards: [] }
            exploration.map_info.push(map)
            maps.set(goal.regionid, map)
        }
        valid(map.lv <= curve.length && uint(map.exp + goal.exploreexp), 'Invalid exploration experience range')
        map.exp += goal.exploreexp
        while (map.lv < curve.length && map.exp >= curve[map.lv].levelUpExp) {
            map.exp -= curve[map.lv].levelUpExp
            map.lv++
        }
        map.time = now
        const mission = missions.get(id) ?? { exploration_id: id }
        if (!missions.has(id)) exploration.mission_info.push(mission)
        Object.assign(mission, { num, complete: true })
        missions.set(id, mission)
        changedMissions.push(mission)
        changedMaps.add(goal.regionid)
    }
    if (!changedMissions.length) return null
    state.exploration = exploration
    return { map_info: [...changedMaps].map((id) => maps.get(id)), mission_info: changedMissions, login: false }
}
