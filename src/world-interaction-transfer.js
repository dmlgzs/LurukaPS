import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { worldCondition } from './handlers/world-objects.js'
import { WorldObjectCatalog } from './world-objects.js'
import { tableExportManifest } from './table-source.js'
import { requireWorldInteractionRange } from './world-interaction-range.js'
import { playerIsInBattle } from './player-battle-state.js'

const caches = new WeakMap(),
    transferActions = new Set([10, 11, 73])
const integer = (value) => {
    const text = String(value ?? '').trim()
    if (!/^[+-]?\d+$/.test(text)) return null
    const number = Number(text)
    return Number.isInteger(number) && number >= -0x80000000 && number <= 0x7fffffff ? number : null
}
function operations(value) {
    if (!value) return []
    ensure(typeof value === 'string', 'Transfer interaction list is malformed', ErrorCode.GameConfig)
    const ids = value.split('|').map(integer)
    ensure(
        ids.every((id) => id !== null && id >= 0),
        'Transfer interaction identity is malformed',
        ErrorCode.GameConfig,
    )
    return ids
}
function bindings(tables, map) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = { world: new WorldObjectCatalog(tables), maps: new Map() }))
    if (cache.maps.has(map)) return cache.maps.get(map)
    const byPoint = new Map(),
        name = 'worldmap_' + map,
        manifest = tableExportManifest(tables)
    if (manifest && !manifest.names.has(name)) {
        cache.maps.set(map, byPoint)
        return byPoint
    }
    for (const row of cache.world.get(name)) {
        if (row.cityId !== map) continue
        let ids = operations(row.interactOptions),
            raw = row.interactOverrideParams,
            spawner = tables.find('world_spawner', row.spawnerId)
        // Current WorldInteractEntityController uses spawner ops/params only
        // if the row's whole operation list is empty, never per missing tuple.
        if (!ids.length) {
            if (!spawner) continue
            ids = operations(spawner.interactOps)
            raw = spawner.interactParams
        }
        const actions = ids.map((id) => tables.find('world_interact', id))
        // Current factory060282c3:10=TransferSceneAction,11=TransferPointAction,
        // 73=TransferHomeRoadsignAction. All parse a point and send zero flags.
        if (!actions.some((action) => transferActions.has(action?.interactAction))) continue
        ensure(
            raw === undefined || raw === null || typeof raw === 'string',
            'Transfer interaction parameters are malformed',
            ErrorCode.GameConfig,
        )
        const tuples = String(raw ?? '')
            .split('|')
            .map((text) => text.split('#'))
        for (let index = 0; index < actions.length; index++) {
            const action = actions[index]
            if (!transferActions.has(action?.interactAction)) continue
            const tuple = tuples[index] ?? [],
                pointId = integer(tuple[tuple.length > 1 ? 1 : 0])
            if (!(pointId > 0)) continue // Native Int32.TryParse/zero has no transfer.
            const point = tables.find('world_borthpos', pointId)
            if (!point || point.cityId !== map) continue // Cross-scene uses the existing9100 path.
            const object = cache.world.object(map, row.id)
            if (!byPoint.has(pointId)) byPoint.set(pointId, [])
            byPoint.get(pointId).push({ ...object, action })
        }
    }
    cache.maps.set(map, byPoint)
    return byPoint
}

// Current point/scene/roadsign RequestTransfer sends zero presentation
// and keep=false. A same-scene interactive door is not a waypoint unlock, task
// action or blueprint return, even when the player is currently doing a quest.
export function currentWorldInteractionTransferPoint(c, point, request) {
    const { tables, state } = c,
        map = state.world?.map_id
    if (
        !point ||
        point.cityId !== map ||
        request.is_stuck === true ||
        (request.client_trans_data ?? 0) !== 0 ||
        (request.is_keep_playable ?? false) !== false
    )
        return null
    const candidates = (bindings(tables, map).get(point.id) ?? []).filter(({ row, action }) => {
        const saved = state.worldObjects?.[`${map}:${row.id}`]
        return (
            saved?.active !== false &&
            !((saved?.complete ?? !!row.initialCompleteState) && row.keepOnComplete === 0) &&
            worldCondition(row.appearCond, state, tables) &&
            !(row.disappearCond && worldCondition(row.disappearCond, state, tables))
        )
    })
    if (!candidates.length) return null
    const distance = (entry) =>
        ['x', 'y', 'z'].reduce((sum, key) => sum + (state.world.pos?.[key] - entry.pos[key]) ** 2, 0)
    const selected = candidates.reduce((best, entry) => (distance(entry) < distance(best) ? entry : best))
    const { row, spawner, action, pos } = selected
    ensure(
        !action.interactCond && !action.showcondition,
        'Conditional transfer interaction contract is unavailable',
        ErrorCode.FunctionClosed,
    )
    ensure(
        Number.isFinite(action.interactRange) && action.interactRange > 0,
        'Transfer interaction range is malformed',
        ErrorCode.GameConfig,
    )
    requireWorldInteractionRange(c, {
        position: pos,
        baseCm: action.interactRange * 100,
        scope: 'world-interaction-transfer',
        targetId: row.id,
        spawnerId: spawner.id,
        objectType: spawner.objectType,
        message: 'Transfer interaction is too far away',
    })
    if (!action.battleInteract)
        ensure(!playerIsInBattle(state), 'Transfer interaction is unavailable in battle', ErrorCode.PlayerInFight)
    return { pointId: point.id, mapId: map, objectId: row.id, spawnerId: spawner.id, interactionId: action.id }
}
