import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const catalogs = new WeakMap()
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    valid(tables.find('common_condition', 2500)?.name === 'TaskEventAction', 'Point exploration condition changed')
    const missions = [],
        curves = new Map(),
        ids = new Set()
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('2500|')) continue
        const tokens = row.condition.split('|').map(Number)
        valid(tokens.length === 5 && tokens.every(uint) && tokens[4] === 1, 'Invalid point exploration condition')
        const [, spawnerId, mapId, objectId] = tokens
        const object = tables.find(`worldmap_${mapId}`, objectId)
        const spawner = tables.find('world_spawner', spawnerId)
        valid(
            uint(row.id) &&
                row.id > 0 &&
                !ids.has(row.id) &&
                uint(row.exploreexp) &&
                row.regionid === mapId &&
                object?.cityId === mapId &&
                object.spawnerId === spawnerId &&
                [21, 22].includes(spawner?.objectType),
            'Invalid point exploration source binding',
        )
        ids.add(row.id)
        missions.push({ id: row.id, mapId, objectId, pointId: object.expandId, exp: row.exploreexp })
        if (!curves.has(mapId)) {
            const curve = tables
                .get('explore_map_reward')
                .filter((r) => r.mapId === mapId)
                .sort((a, b) => a.exploreLevel - b.exploreLevel)
            valid(
                curve.length > 0 &&
                    curve.every((r, i) => r.exploreLevel === i + 1 && uint(r.levelUpExp) && r.levelUpExp > 0),
                'Invalid current exploration level curve',
            )
            curves.set(mapId, curve)
        }
    }
    const result = { missions, curves }
    catalogs.set(tables, result)
    return result
}

// Only current2500 point goals are produced here. Other exploration condition
// families need their own authoritative event sources, not point/GM guesses.
export function observeWorldPointExploration(tables, state, now) {
    valid(uint(now), 'Invalid point exploration clock')
    const source = catalog(tables),
        previous = state.exploration ?? { map_info: [], mission_info: [] }
    valid(Array.isArray(previous.map_info) && Array.isArray(previous.mission_info), 'Invalid exploration lists')
    const exploration = structuredClone(previous),
        maps = new Map(),
        missions = new Map(),
        changedMaps = new Set(),
        changedMissions = []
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
    for (const goal of source.missions) {
        if (missions.get(goal.id)?.complete) continue
        const receipt = state.worldObjects?.[`${goal.mapId}:${goal.objectId}`]
        if (
            receipt?.complete !== true ||
            receipt.claims?.complete !== true ||
            !state.world.points?.includes(goal.pointId)
        )
            continue
        let map = maps.get(goal.mapId)
        if (!map) {
            map = { map_id: goal.mapId, lv: 0, exp: 0, time: now, rewards: [] }
            exploration.map_info.push(map)
            maps.set(goal.mapId, map)
        }
        const curve = source.curves.get(goal.mapId)
        valid(map.lv <= curve.length && uint(map.exp + goal.exp), 'Invalid exploration experience range')
        map.exp += goal.exp
        while (map.lv < curve.length && map.exp >= curve[map.lv].levelUpExp) {
            map.exp -= curve[map.lv].levelUpExp
            map.lv++
        }
        map.time = now
        const mission = missions.get(goal.id) ?? { exploration_id: goal.id }
        if (!missions.has(goal.id)) exploration.mission_info.push(mission)
        Object.assign(mission, { num: 1, complete: true })
        missions.set(goal.id, mission)
        changedMissions.push(mission)
        changedMaps.add(goal.mapId)
    }
    if (!changedMissions.length) return null
    state.exploration = exploration
    return { map_info: [...changedMaps].map((id) => maps.get(id)), mission_info: changedMissions, login: false }
}
