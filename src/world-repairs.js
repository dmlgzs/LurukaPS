import { WorldObjectCatalog } from './world-objects.js'
import { createHash } from 'node:crypto'
import { noticeSourceFingerprint } from './source-diagnostics.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

function unavailableSavedRepair(tables, map, id, record) {
    // This 1.0.0 export retains recipe 10121, but removed world object
    // 2610017. Only this proven historical identity is retired; unrelated
    // current map additions/removals cannot invalidate its saved receipt.
    if (map !== 100 || id !== 2610017 || record.claims?.repair?.id !== 10121) return false
    const rows = tables.get('worldmap_100')
    const ids = rows.map((row) => row.id).sort((a, b) => a - b)
    ensure(
        ids.length > 0 && ids.every((n) => Number.isSafeInteger(n) && n > 0) && new Set(ids).size === ids.length,
        'Current repair map identity catalogue is malformed',
        ErrorCode.GameConfig,
    )
    noticeSourceFingerprint(
        'world-repairs:identities',
        '7a8c24c143a5e4675957e0e290d8412215e06cf1c650400c6663d23b619d2881',
        createHash('sha256').update(JSON.stringify(ids)).digest('hex'),
    )
    return !ids.includes(id)
}

export function isCurrentSavedWorldObject(tables, state, key) {
    const [map, id] = key.split(':').map(Number)
    return !unavailableSavedRepair(tables, map, id, state.worldObjects?.[key] ?? {})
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
    const records = (state.worldObjects ??= {}),
        root = records[`${map}:${objectId}`]
    if (!root?.claims?.repair) return []
    const { row, spawner } = catalog.object(map, objectId)
    root.active = true
    root.complete = true
    root.state_data = { ...root.state_data, step: 1, complete: true }
    const repairTime = root.claims.repair.time
    retainUntimedRepairState(root, spawner, repairTime)
    const fsm = tables.find('world_fsm', row.fsm || spawner.fsm)
    const output = [root]
    for (const token of String(fsm?.intParam ?? '').split('|')) {
        const [name, value] = token.split('#'),
            id = Number(value)
        if (!/^(repair_obj|damage_obj|repair_point)_\d+$/.test(name) || !Number.isSafeInteger(id) || id <= 0) continue
        const { spawner: childSpawner } = catalog.object(map, id)
        const key = `${map}:${id}`,
            old = records[key]
        const record = {
            ...old,
            obj_id: id,
            active: name.startsWith('repair_obj_'),
            complete: false,
            state_data: { ...old?.state_data, step: 0, complete: false },
        }
        retainUntimedRepairState(record, childSpawner, repairTime)
        records[key] = record
        output.push(record)
    }
    return output.map(({ claims, ...obj }) => obj)
}
export function repairSavedWorldRepairs(tables, state) {
    const catalog = new WorldObjectCatalog(tables)
    for (const [key, record] of Object.entries(state.worldObjects ?? {})) {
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
