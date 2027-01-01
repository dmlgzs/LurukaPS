import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Current 1.0 MapManager.GetAllTransferNode/GetAllSubTransferNode and
// mapSievingType; EWorldObjectType.TransferPointSmall/TransferPointSecondary.
const transferTypes = new Map([
    [2, 21],
    [44, 22],
])
const uint = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff
function index(tables, name) {
    const rows = tables.get(name)
    ensure(Array.isArray(rows), `World point table unavailable: ${name}`, ErrorCode.GameConfig)
    const result = new Map()
    for (const row of rows) {
        ensure(
            row && uint(row.id) && !result.has(row.id),
            `World point table identity malformed: ${name}`,
            ErrorCode.GameConfig,
        )
        result.set(row.id, row)
    }
    return result
}
function coordinates(value, length, label) {
    ensure(
        typeof value === 'string' &&
            value.split('|').length === length &&
            value.split('|').every((part) => part.trim() !== '' && Number.isFinite(Number(part))),
        `World point ${label} malformed`,
        ErrorCode.GameConfig,
    )
}

// GetAllTransferNode resolves the object and destination from the marker.
// Fog anchors can omit the reverse ID, but must have one exact forward link.
export function matchesWorldPointMarker(tables, object, mark) {
    if (!mark || mark.worldId !== object.cityId || mark.worldmapId !== object.id || mark.posId !== object.expandId)
        return false
    if (object.filterMark !== 0) return object.filterMark === mark.id
    if (mark.mapMaskLock !== 1) return false
    let match
    for (const row of tables.get('world_filter_mark')) {
        if (row.worldId !== mark.worldId || row.worldmapId !== object.id) continue
        if (match) return false
        match = row
    }
    return match?.id === mark.id
}

export function currentWorldPointCatalogue(tables) {
    const marks = index(tables, 'world_filter_mark')
    const points = index(tables, 'world_borthpos')
    const spawners = index(tables, 'world_spawner')
    const cities = index(tables, 'world_city')
    const maps = new Map()
    const bindings = []
    const displayOnly = []
    const selected = new Set()
    for (const mark of marks.values()) {
        if (!transferTypes.has(mark.markType)) continue
        ensure(
            uint(mark.worldId) && cities.has(mark.worldId),
            'World point marker city unavailable',
            ErrorCode.NoWorldCityConf,
        )
        ensure(
            typeof mark.icon === 'string' && mark.icon.split('|')[0].trim(),
            'World point marker icon unavailable',
            ErrorCode.GameConfig,
        )
        if (!maps.has(mark.worldId)) maps.set(mark.worldId, index(tables, `worldmap_${mark.worldId}`))
        const object = maps.get(mark.worldId).get(mark.worldmapId)
        ensure(object && object.cityId === mark.worldId, 'World point marker object unavailable', ErrorCode.GameConfig)
        const spawner = spawners.get(object.spawnerId)
        ensure(spawner, 'World point spawner unavailable', ErrorCode.SpawnerConfIsNull)
        const point = points.get(mark.posId)
        ensure(point, 'World point destination unavailable', ErrorCode.NotFoundBirthPoint)
        ensure(cities.has(point.cityId), 'World point destination city unavailable', ErrorCode.NoWorldCityConf)
        ensure([0, 1].includes(point.lockPoint), 'World point lock state malformed', ErrorCode.GameConfig)
        coordinates(point.borthPoint, 6, 'destination coordinates')
        coordinates(object.position, 3, 'object coordinates')
        const binding = {
            pointId: point.id,
            mapId: mark.worldId,
            markId: mark.id,
            markType: mark.markType,
            objectId: object.id,
            spawnerId: spawner.id,
            objectType: spawner.objectType,
            locked: point.lockPoint === 1,
        }
        if (spawner.objectType !== transferTypes.get(mark.markType)) {
            // Native map markers also include inter-scene entrances. They are
            // display/transport destinations, not activatable star-vein objects.
            ensure(
                point.cityId !== mark.worldId,
                'World point local marker object type unsupported',
                ErrorCode.FunctionClosed,
            )
            displayOnly.push({ ...binding, destinationMapId: point.cityId, reason: 'cross-scene-entrance' })
            continue
        }
        ensure(
            point.type === 2 && point.cityId === mark.worldId && matchesWorldPointMarker(tables, object, mark),
            'World point activation binding differs from map marker',
            ErrorCode.GameConfig,
        )
        ensure(!selected.has(point.id), 'World point activation destination duplicated', ErrorCode.GameConfig)
        selected.add(point.id)
        bindings.push(binding)
    }
    ensure(bindings.length > 0, 'World point activation catalogue unavailable', ErrorCode.FunctionClosed)
    bindings.sort((a, b) => a.pointId - b.pointId)
    displayOnly.sort((a, b) => a.markId - b.markId)
    return { pointIds: bindings.map((row) => row.pointId), bindings, displayOnly }
}
