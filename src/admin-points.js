// Client EWorldType: 1 = 大世界, 3 = 家园. Every other type is a dungeon or a
// scene the client normally only enters through its own gameplay.
const openScenes = new Set([1, 3])
// World map markers of the star-vein and simple transfer nodes.
const nodeMarks = new Set([2, 44])
const SCENE_WARNING = '该地点在副本或特殊场景内，不经玩法直接进入可能无法正常离开或显示异常。'

const words = (value) => (typeof value === 'string' ? value.trim() : '')
function coordinates(point) {
    const parts = String(point.borthPoint ?? '').split('|'),
        values = parts.map((part) => (part.trim() ? Number(part) : Number.NaN))
    return (values.length === 3 || values.length === 6) && values.every(Number.isFinite) ? values.slice(0, 3) : null
}

// Destinations /tp can reach, most useful first: transfer nodes, then named
// places, then the unnamed ones described by the closest named place. Points
// whose scene is missing from the current tables or whose coordinates are
// unusable are left out.
export function adminTeleportRows(tables) {
    const cities = new Map(tables.get('world_city').map((row) => [row.id, row]))
    const marks = new Map()
    for (const mark of tables.get('world_filter_mark')) {
        const name = words(mark.name)
        if (!mark.posId || !name || !nodeMarks.has(mark.markType)) continue
        const previous = marks.get(mark.posId)
        // An entrance shown on another map points here too; prefer the local marker.
        const local = tables.find('world_borthpos', mark.posId)?.cityId === mark.worldId
        if (!previous || (local && !previous.local)) marks.set(mark.posId, { name, local })
    }
    const named = new Map()
    const rows = []
    for (const point of tables.get('world_borthpos')) {
        const city = cities.get(point.cityId),
            position = coordinates(point)
        if (!city || !position) continue
        const mark = marks.get(point.id),
            name = mark?.name ?? words(point.name),
            open = openScenes.has(city.type)
        if (name) {
            if (!named.has(city.id)) named.set(city.id, [])
            named.get(city.id).push({ name: name.split('·')[0], position })
        }
        rows.push({
            id: point.id,
            cityId: city.id,
            name,
            map: words(city.city) || `场景 ${city.id}`,
            position,
            node: !!mark,
            warning: open ? '' : SCENE_WARNING,
            order: (open ? 0 : 3) + (mark ? 0 : name ? 1 : 2),
        })
    }
    for (const row of rows) {
        if (row.name) continue
        let best,
            distance = Infinity
        for (const place of named.get(row.cityId) ?? []) {
            const next = Math.hypot(...place.position.map((value, i) => value - row.position[i]))
            if (next < distance) [best, distance] = [place, next]
        }
        row.name = best ? `${best.name}附近` : '未命名地点'
    }
    return rows
        .sort((a, b) => a.order - b.order || a.id - b.id)
        .map(({ order, cityId, position, ...row }) => ({ ...row, position: position.map(Math.round) }))
}

// Living own cards still in hand: the only targets /duelsp accepts.
export function adminDuelHand(state, name) {
    const run = state.combat?.npcDuel
    if (
        !run ||
        run.result ||
        !run.entities_sent ||
        run.map_id !== state.world.map_id ||
        state.multiCampaign?.arena_status !== 4
    )
        return { active: false, items: [] }
    const items = Object.values(run.actors)
        .filter((actor) => {
            const entity = state.combat.entities[actor.uuid]
            return actor.camp === 1 && !run.in_fight[actor.uuid] && entity?.hp > 0 && (entity.alive_state ?? 0) === 0
        })
        .map((actor) => ({ id: actor.uuid, petId: actor.config_id, name: name(actor.config_id) }))
    return { active: true, items }
}
