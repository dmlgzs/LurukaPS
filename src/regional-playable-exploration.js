import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { declaredWorldAreas } from './world-area-membership.js'
import { completeExplorationMissions } from './exploration-progress.js'

const models = new WeakMap(),
    warned = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function warn(tables, key, reason) {
    if (!warned.has(tables)) warned.set(tables, new Set())
    if (warned.get(tables).has(key)) return
    warned.get(tables).add(key)
    console.warn('[regional-exploration] ' + JSON.stringify({ event: 'unresolved-playable-source', key, reason }))
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    ensure(
        tables.find('common_condition', 13126)?.name === 'RegionAreaPlayAbleTimes',
        'Regional playable condition changed',
        ErrorCode.GameConfig,
    )
    const areas = new Map(tables.get('world_area').map((r) => [r.id, r])),
        rules = [],
        sources = new Map()
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('13126|')) continue
        const p = row.condition.split('|').map(Number)
        ensure(
            p.length === 4 &&
                p.every(positive) &&
                row.regionid === p[1] &&
                row.areaid === p[2] &&
                areas.get(p[2])?.sceneId === p[1],
            'Invalid regional playable selectors',
            ErrorCode.GameConfig,
        )
        ensure(p[3] === 1, 'Regional playable repeated-count conditions are not implemented', ErrorCode.FunctionClosed)
        rules.push({ id: row.id, map: p[1], area: p[2], count: p[3] })
    }
    for (const map of new Set(rules.map((r) => r.map))) {
        const regionIds = new Set(rules.filter((r) => r.map === map).map((r) => r.area)),
            groups = new Map()
        for (const row of tables.get('worldmap_' + map)) {
            if (
                row.cityId !== map ||
                tables.find('world_spawner', row.spawnerId)?.objectType !== 101 ||
                !positive(row.expandId)
            )
                continue
            const scoped = declaredWorldAreas(areas, map, row.worldAreaIds),
                matching = scoped && [...scoped].filter((id) => regionIds.has(id)).sort((a, b) => a - b)
            if (!groups.has(row.expandId)) groups.set(row.expandId, [])
            groups.get(row.expandId).push(matching?.length ? matching : null)
        }
        for (const [id, scopes] of groups) {
            const first = scopes[0],
                same = first && scopes.every((s) => s && JSON.stringify(s) === JSON.stringify(first))
            sources.set(`${map}:${id}`, same && tables.find('playable', id) ? new Set(first) : null)
        }
    }
    const result = { rules, sources }
    models.set(tables, result)
    return result
}

export function observeRegionalPlayableExploration(tables, state, now) {
    const data = model(tables),
        counts = new Map()
    for (const [key, finish] of Object.entries(state.playableFinishes ?? {})) {
        if (!finish || !positive(finish.play_id) || !positive(finish.map_id) || String(finish.play_id) !== key) {
            warn(tables, key, 'invalid-finish-record')
            continue
        }
        if (!data.rules.some((r) => r.map === finish.map_id)) continue
        const sourceKey = `${finish.map_id}:${finish.play_id}`,
            scope = data.sources.get(sourceKey)
        if (!data.sources.has(sourceKey) && tables.find('playable', finish.play_id)) continue // known task/child play, not a declared regional root.
        if (!scope) {
            warn(
                tables,
                sourceKey,
                data.sources.has(sourceKey) ? 'ambiguous-or-unmapped-area' : 'no-declared-world-root',
            )
            continue
        }
        for (const area of scope) {
            const id = `${finish.map_id}:${area}`
            counts.set(id, (counts.get(id) ?? 0) + 1)
        }
    }
    return completeExplorationMissions(
        tables,
        state,
        now,
        data.rules
            .filter((r) => (counts.get(`${r.map}:${r.area}`) ?? 0) >= r.count)
            .map((r) => ({ id: r.id, num: r.count })),
    )
}
