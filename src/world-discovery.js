import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { TaskGraphs, asList } from './tasks.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './dirty-rows.js'
import { rebornDoorEnemySource } from './reborn-door-source.js'
import { isCurrentDynamicWorldObjectId, isActiveDynamicEgg } from './world-object-aoi.js'
import { worldView } from './world-object-draft.js'
const catalogs = new WeakMap()
// EggTakeupProcessor reports dynamicRefreshPosId, not the allocated object ID.
// Build this set at most once per relevant batch, never for static discoveries.
function activeEggPoints(tables, state, map) {
    const points = new Set()
    if (state.sharedTeamRun) return points
    const records = worldView(state)
    for (const key in records) {
        const record = records[key]
        if (!isActiveDynamicEgg(tables, map, key, record)) continue
        const dynamic = record.expand_data.dynamic_obj
        if (dynamic.source_type !== 3 || !dynamic.refresh_pos_id) continue
        const position = tables.find('world_reborn_pos', dynamic.refresh_pos_id)
        if (position?.sceneId === map && position.groupId === dynamic.refresh_id) points.add(position.id)
    }
    return points
}
function definedIn(value, id, map, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 12) return false
    if (value.createNpcId === id && value.sceneId === map) return true
    return Object.values(value).some((child) => definedIn(child, id, map, depth + 1))
}
export function recordWorldDiscovery(tables, state, ids) {
    ensure(Array.isArray(ids) && ids.length > 0 && ids.length <= 256, 'Invalid discovery object batch')
    ensure(
        ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff),
        'Invalid discovery object id',
    )
    let catalog = catalogs.get(tables)
    if (!catalog)
        catalogs.set(tables, (catalog = { world: new WorldObjectCatalog(tables), graphs: new TaskGraphs(tables) }))
    const map = state.world.map_id,
        unique = [...new Set(ids)]
    let eggPoints
    for (const id of unique) {
        let known = catalog.world.find('worldmap_' + map, id)
        // OnBossEnterBattleRange sends the live group's object ID. An
        // allocated ID alone does not prove that it belongs to this run.
        if (
            !known &&
            isCurrentDynamicWorldObjectId(id) &&
            worldView(state)?.[map + ':' + id]?.expand_data?.dynamic_obj
        ) {
            const source = rebornDoorEnemySource(tables, state, id)
            ensure(
                source?.door.status === 'entered' &&
                    source.record.obj_id === id &&
                    source.record.active === true &&
                    !source.record.complete &&
                    source.record.expand_data.dynamic_obj.refresh_pos_id === source.portal.target.id,
                'Dynamic object cannot be discovered in this encounter',
                ErrorCode.CannotDiscovery,
            )
            continue
        }
        if (!known) {
            const position = tables.find('world_reborn_pos', id)
            if (position?.sceneId === map && tables.find('world_reborn_group', position.groupId)?.type === 2) {
                eggPoints ??= activeEggPoints(tables, state, map)
                ensure(eggPoints.has(id), 'No active egg at this discovery point', ErrorCode.CannotDiscovery)
                continue
            }
        }
        if (!known)
            known = (readDraftField(state, 'tasks') ?? []).some((task) => {
                const graph = catalog.graphs.get(task.task_id),
                    nodes = new Set(task.nodes.map((n) => n.node_id))
                return (
                    task.nodes.some((node) => definedIn(graph.nodes.get(node.node_id), id, map)) ||
                    asList(graph.npcs).some(
                        (data) =>
                            taskOverrideNodeIds(data, 'field_520407').some((node) => nodes.has(node)) &&
                            definedIn(data, id, map),
                    ) ||
                    graph.controllers.some(
                        (data) => taskOverrideNodeIds(data).some((node) => nodes.has(node)) && definedIn(data, id, map),
                    )
                )
            })
        ensure(known, 'Discovery object is not in current map')
    }
    const discoveries = readDraftField(state, 'worldDiscoveredObjects') ?? []
    const pending = new Set(unique)
    for (const obj of discoveries) {
        if (obj.map_id === map) pending.delete(obj.obj_id)
        if (!pending.size) return { ids: unique, changed: false }
    }
    const added = Array.from(pending, (obj_id) => ({ map_id: map, obj_id }))
    state.worldDiscoveredObjects = [...discoveries, ...added]
    return { ids: unique, changed: true, added }
}
