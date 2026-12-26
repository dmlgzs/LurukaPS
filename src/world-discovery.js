import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { TaskGraphs, asList } from './tasks.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './dirty-rows.js'
import { rebornDoorEnemySource } from './reborn-door-source.js'
import { isCurrentDynamicWorldObjectId } from './world-object-aoi.js'
import { worldView } from './world-object-draft.js'
const catalogs = new WeakMap()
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
    state.worldDiscoveredObjects = [...discoveries, ...Array.from(pending, (obj_id) => ({ map_id: map, obj_id }))]
    return { ids: unique, changed: true }
}
