import { catalogIds } from './catalog-ids.js'
import { worldElevatorFloors } from './world-elevators.js'
import { worldView, hasWorldDraft, putWorld } from './world-object-draft.js'
import { isDeepStrictEqual } from 'node:util'
import { WorldObjectCatalog } from './world-objects.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const retiredRepairObject = 2610017
function unavailableSavedRepair(tables, map, id, record) {
    // This 1.0.0 export retains recipe 10121, but removed world object
    // 2610017. Only this proven historical identity is retired; unrelated
    // current map additions/removals cannot invalidate its saved receipt.
    if (map !== 100 || id !== retiredRepairObject || record.claims?.repair?.id !== 10121) return false
    const ids = catalogIds(tables.get('worldmap_100'))
    ensure(ids, 'Current repair map identity catalogue is malformed', ErrorCode.GameConfig)
    return !ids.has(id)
}

export function isCurrentSavedWorldObject(tables, state, key) {
    if (!key.endsWith(':' + retiredRepairObject)) return true
    const [map, id] = key.split(':').map(Number)
    return !unavailableSavedRepair(tables, map, id, worldView(state)?.[key] ?? {})
}

function retainUntimedRepairState(record, spawner, repairTime) {
    // Current ServerMap adds10 to next_time and queues inactive records when
    // that value exceeds time. Untimed repair overrides must not look like a
    // new epoch-zero timer. Recover only from the existing accepted receipt.
    if (
        String(spawner.spawnerReborn ?? '').trim() ||
        !Number.isSafeInteger(repairTime) ||
        repairTime <= 0 ||
        repairTime > 0xffffffff
    )
        return
    const previousTime =
        Number.isSafeInteger(record.time) && record.time >= 0 && record.time <= 0xffffffff ? record.time : 0
    record.time = Math.max(previousTime, repairTime)
    record.next_time = 0
}

export function applyRepairVisuals(tables, state, map, objectId, catalog = new WorldObjectCatalog(tables)) {
    const rootKey = `${map}:${objectId}`,
        saved = worldView(state)?.[rootKey]
    if (!saved?.claims?.repair) return []
    const managed = hasWorldDraft(state),
        root = managed && Object.isFrozen(saved) ? { ...saved } : saved
    const { row, spawner } = catalog.object(map, objectId)
    // Repair completion and the current elevator floor share one WorldObj.
    // Replaying a repair receipt must not move an already repaired elevator.
    const floor = root.state_data?.step,
        step = worldElevatorFloors(row, spawner)?.includes(floor) ? floor : 1
    root.active = true
    root.complete = true
    root.state_data = { ...root.state_data, step, complete: true }
    const repairTime = root.claims.repair.time
    retainUntimedRepairState(root, spawner, repairTime)
    if (root !== saved && !isDeepStrictEqual(root, saved)) putWorld(state, rootKey, root)
    const fsm = tables.find('world_fsm', row.fsm || spawner.fsm)
    const output = [root]
    for (const token of String(fsm?.intParam ?? '').split('|')) {
        const [name, value] = token.split('#'),
            id = Number(value)
        if (!/^(repair_obj|damage_obj|repair_point)_\d+$/.test(name) || !Number.isSafeInteger(id) || id <= 0) continue
        const { spawner: childSpawner } = catalog.object(map, id)
        const key = `${map}:${id}`,
            old = worldView(state)[key]
        const record = {
            ...old,
            obj_id: id,
            active: name.startsWith('repair_obj_'),
            complete: false,
            state_data: { ...old?.state_data, step: 0, complete: false },
        }
        retainUntimedRepairState(record, childSpawner, repairTime)
        if (!managed || !isDeepStrictEqual(record, old)) putWorld(state, key, record)
        output.push(record)
    }
    return output.map(({ claims, ...obj }) => obj)
}
export function repairSavedWorldRepairs(tables, state) {
    const catalog = new WorldObjectCatalog(tables)
    for (const [key, record] of Object.entries(worldView(state) ?? {})) {
        if (!record.claims?.repair) continue
        const [map, id] = key.split(':').map(Number),
            config = tables.find('common_world_repair', record.claims.repair.id)
        if (config?.cityId !== map || config.worldmapId !== id) continue
        if (unavailableSavedRepair(tables, map, id, record)) {
            state.compatibilityDiagnostics ??= {}
            state.compatibilityDiagnostics.worldRepairs ??= {}
            state.compatibilityDiagnostics.worldRepairs[key] = {
                version: '1.0.0',
                reason: 'unavailableCurrentObject',
                repairId: config.id,
            }
            continue
        }
        applyRepairVisuals(tables, state, map, id, catalog)
    }
}
