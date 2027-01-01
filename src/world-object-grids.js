import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { WorldObjectCatalog } from './world-objects.js'
import { savedWorldObjectSnapshot } from './saved-world-objects.js'
import { worldView } from './world-object-draft.js'
import { entrustCorpseSnapshot } from './entrust.js'
import { syncWorldMapUnlocks } from './world-map-unlocks.js'

// ServerMap.SetObjectQueryCenter sends the not-yet-synced subset of a 3x3
// neighborhood. LOCAL: do not reject on a stale server movement sample.
function requestedCells(rows) {
    ensure(rows?.length > 0 && rows.length <= 9, 'Invalid object grid batch', ErrorCode.InvalidArgument)
    const cells = new Map()
    let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity
    for (const { x = 0, y = 0, z = 0 } of rows) {
        ensure(y === 0, 'Object grids use the XZ plane', ErrorCode.InvalidArgument)
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minZ = Math.min(minZ, z)
        maxZ = Math.max(maxZ, z)
        cells.set(x + ':' + z, { x, y, z })
    }
    ensure(maxX - minX <= 2 && maxZ - minZ <= 2, 'Object grids must share one neighborhood', ErrorCode.InvalidArgument)
    return cells
}

// TryGetObjectQueryGrid truncates Unity's float32 metres to centimetres
// before flooring each coordinate. Dynamic record positions are already cm.
const cm = (metres) => Math.trunc(Math.fround(Math.fround(metres) * 100))
function groupByCell(world, state, map, size) {
    const cells = new Map()
    const table = world.staticMapName(map)
    for (const object of savedWorldObjectSnapshot(world.tables, state, map)) {
        let x, z
        if (object.expand_data?.dynamic_obj) {
            x = object.pos?.x
            z = object.pos?.z
        } else {
            const row = table && world.find(table, object.obj_id)
            if (!row || row.cityId !== map) continue
            const coords = String(row.position).split('|')
            x = cm(Number(coords[0]))
            z = cm(Number(coords[2]))
        }
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue
        const key = Math.floor(x / size) + ':' + Math.floor(z / size)
        const group = cells.get(key)
        if (group) group.push(object)
        else cells.set(key, [object])
    }
    return cells
}

export function worldGridQuery(tables) {
    const world = new WorldObjectCatalog(tables)
    const cache = new WeakMap()
    // 1.0 has no aoi_view_size. The 1.1 client fallback is 160 metres.
    const size =
        Math.max(1, Number(tables.get('game').find((row) => row.title === 'aoi_view_size')?.value ?? 160)) * 100
    return (c, r) => {
        const request = requestedCells(r.obj_indexs)
        const { state } = c,
            map = state.world.map_id
        ensure(!state.sharedTeamRun, 'Shared scene object grids are not supported', ErrorCode.FunctionClosed)
        const records = worldView(state)
        const objs = []
        if (records) {
            let entry = cache.get(records)
            if (entry?.map !== map) {
                entry = { map, cells: groupByCell(world, state, map, size) }
                if (Object.isFrozen(records)) cache.set(records, entry)
            }
            for (const key of request.keys()) {
                const group = entry.cells.get(key)
                if (group) objs.push(...group)
            }
        }
        // MapUnlockCond reads the 9123 cache while the first 9103 applies
        // objects. Publish the set before releasing the grid waiters.
        if (!c.worldGridActive) syncWorldMapUnlocks(tables, state, undefined, c.stageProjection, c.pushBefore)
        // RefreshMapInfo applies objects before marking even empty cells as
        // synced. The 9171 callback alone never releases the grid waiters.
        const update = {
            cmd: 2,
            map_id: map,
            map_info: {
                map_id: map,
                creator_id: c.id,
                objs: entrustCorpseSnapshot(state, objs),
                obj_indexs: [...request.values()],
            },
        }
        if (c.pushWorldObjects) c.pushWorldObjects(update, { before: true })
        else c.pushBefore('CSProtoWorldMapSync', update)
        return {}
    }
}
