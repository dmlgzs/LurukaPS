// Client area identity, recovered from the current build's native code.
//
// TDWorldAreaTable.CalculateBelongArea (RVA 0x3F5DF10) walks every world_area
// row of the scene, keeps the rows whose polygon contains the player position
// and chooses the smallest AABB area (CalculateBelongAreaInternal RVA 0x3F5DB50;
// AABBArea RVA 0x3F5C420). The multi-player city rows take part in that choice:
// only the explicit IgnoreMultiPlayerCity variant (RVA 0x3F5DAB0) skips them.
//
// Map identity on the wire is a different question. MultiPlayerCityMgr
// .OnWorldMapSync (RVA 0x6295C90) reads map_info.area_id for cmd 256 and treats
// any non-zero value as "in multi-player city" (ChangeMultiCityState RVA
// 0x6291240 has no world_area validation). The value therefore has to be the
// client's designated multi-player city area, never an arbitrary sub-area that
// happens to be saved, and never a hardcoded scene number.

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

function polygon(row) {
    return String(row?.vertices ?? '')
        .split('|')
        .filter(Boolean)
        .map((text) => text.split('#').map(Number))
        .filter((point) => point.length === 3 && point.every(Number.isFinite))
}

// Even-odd point in polygon on the horizontal x/z plane, like TDWorldAreaExtend.IsInArea.
export function areaContains(row, pos) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return false
    const points = polygon(row)
    if (points.length < 3) return false
    const x = pos.x / 100,
        z = pos.z / 100
    let inside = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, , zi] = points[i],
            [xj, , zj] = points[j]
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
    }
    return inside
}

// TDWorldAreaExtend.AABBArea: the client's tie-break between nested areas.
export function aabbArea(row) {
    const points = polygon(row)
    if (!points.length) return 0
    const xs = points.map((point) => point[0]),
        zs = points.map((point) => point[2])
    return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs))
}

export function homeMapId(tables) {
    return Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
}

// The area the client itself would report as the current belonging area.
export function belongingAreaId(tables, mapId, pos) {
    if (!uint(mapId) || mapId <= 0) return 0
    const scene = tables.get('world_area').filter((row) => row.sceneId === mapId)
    if (!scene.length) return 0
    const main = scene.filter((row) => !Number(row.mainArea)).sort((a, b) => a.id - b.id)[0]
    if (mapId === homeMapId(tables)) return main?.id ?? 0
    const hits = scene.filter((row) => areaContains(row, pos))
    if (!hits.length) return main?.id ?? 0
    return hits.sort((a, b) => aabbArea(a) - aabbArea(b) || a.id - b.id)[0].id
}

// The client's multi-player city identity for this scene/position (0 = none).
export function multiPlayerCityAreaId(tables, mapId, pos) {
    if (!uint(mapId) || mapId <= 0) return 0
    const rows = tables.get('world_area').filter((row) => row.sceneId === mapId && row.isMultiPlayerCity === 1)
    const hit = rows.filter((row) => areaContains(row, pos)).sort((a, b) => aabbArea(a) - aabbArea(b) || a.id - b.id)[0]
    return hit ? hit.id : 0
}

// map_info.area_id as the client consumes it (MultiPlayerCityMgr cmd 256).
export function sceneAreaId(tables, mapId, areaId, pos) {
    if (mapId === homeMapId(tables)) {
        const home = tables.get('world_area').filter((row) => row.sceneId === mapId && !Number(row.mainArea))
        return home.sort((a, b) => a.id - b.id)[0]?.id ?? 0
    }
    return multiPlayerCityAreaId(tables, mapId, pos)
}

// Login repair: the saved area is the same client identity as map_info.area_id
// (0 = not a multi-player city). A value that no longer matches the position,
// or that was invented by old server positioning, is stale; the client recomputes
// it from position. Nothing else is touched.
export function repairSavedSceneArea(tables, state) {
    const w = state.world
    if (!w || !uint(w.map_id) || w.map_id <= 0 || !w.pos) return false
    const target = sceneAreaId(tables, w.map_id, w.area_id, w.pos)
    if ((w.area_id ?? 0) === target) return false
    const area = tables.find('world_area', w.area_id)
    if (
        area &&
        area.sceneId === w.map_id &&
        areaContains(area, w.pos) &&
        (area.isMultiPlayerCity === 1 || w.map_id === homeMapId(tables))
    )
        return false
    w.area_id = target
    return true
}
