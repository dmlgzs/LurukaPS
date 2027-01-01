import { ensure } from './handlers/common.js'
import { worldView, putWorld } from './world-object-draft.js'
import { ErrorCode } from './error-codes.js'
import { completeExplorationMissions, matchesExplorationRegion } from './exploration-progress.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const catalogs = new WeakMap()
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    valid(tables.find('common_condition', 2500)?.name === 'TaskEventAction', 'Point exploration condition changed')
    const missions = [],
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
                matchesExplorationRegion(tables, row, mapId) &&
                object?.cityId === mapId &&
                object.spawnerId === spawnerId &&
                [21, 22].includes(spawner?.objectType),
            'Invalid point exploration source binding',
        )
        ids.add(row.id)
        missions.push({
            id: row.id,
            key: `${mapId}:${objectId}`,
            mapId,
            objectId,
            pointId: object.expandId,
            marker: object.filterMark,
        })
    }
    const result = { missions }
    catalogs.set(tables, result)
    return result
}

// The map unlock (9105) alone can be administrative. A positive 9125
// mission for this exact object also proves its natural activation, even
// when the point was outside the login scene's visible region.
export function restoreCapturedWorldPoints(tables, state) {
    const points = new Set(state.world.points)
    if (!points.size) return
    const credited = new Set(
        state.exploration.mission_info.filter((row) => row.num === 1).map((row) => row.exploration_id),
    )
    for (const goal of catalog(tables).missions) {
        if (!credited.has(goal.id) || !points.has(goal.pointId) || state.worldObjects?.[goal.key]) continue
        const mark = tables.find('world_filter_mark', goal.marker)
        const point = tables.find('world_borthpos', goal.pointId)
        if (
            mark?.worldId !== goal.mapId ||
            mark.worldmapId !== goal.objectId ||
            mark.posId !== goal.pointId ||
            point?.cityId !== goal.mapId ||
            point.type !== 2
        )
            continue
        const row = tables.find('worldmap_' + goal.mapId, goal.objectId)
        const coords = String(row.position)
            .split('|')
            .map((n) => Math.round(Number(n) * 100))
        if (coords.length !== 3 || !coords.every(Number.isSafeInteger)) continue
        const [x, y, z] = coords
        ;(state.worldObjects ??= {})[goal.key] = {
            obj_id: goal.objectId,
            complete: true,
            active: true,
            pos: { x, y, z },
            claims: { complete: true },
        }
    }
}

// Only current2500 point goals are produced here. Other exploration condition
// families need their own authoritative event sources, not point/GM guesses.
export function observeWorldPointExploration(tables, state, now) {
    const completed = []
    const objects = worldView(state)
    for (const goal of catalog(tables).missions) {
        const receipt = objects?.[goal.key]
        if (
            receipt?.complete !== true ||
            receipt.claims?.complete !== true ||
            !state.world.points?.includes(goal.pointId)
        )
            continue
        completed.push({ id: goal.id, num: 1 })
        // A missing proto2 bool decodes as inactive in ServerMap. Use the
        // existing verified interaction, never a point grant alone, and
        // preserve explicit hiding by the current scene.
        if (receipt.active === undefined && receipt.obj_id === goal.objectId && !receipt.expand_data?.dynamic_obj) {
            const mark = tables.find('world_filter_mark', goal.marker)
            if (mark?.worldId === goal.mapId && mark.worldmapId === goal.objectId && mark.posId === goal.pointId)
                putWorld(state, goal.key, { ...receipt, active: true })
        }
    }
    return completeExplorationMissions(tables, state, now, completed)
}
