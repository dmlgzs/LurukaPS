import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { declaredWorldAreas } from './world-area-membership.js'
import { updateExplorationCounts } from './exploration-progress.js'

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
    const excludes = tables.get('game').filter((r) => r.title === 'EXCLUDE_PLAYABLE_TYPES')
    ensure(
        excludes.length === 1 && excludes[0].type === 'list<int>',
        'Regional playable exclusion list is unavailable',
        ErrorCode.GameConfig,
    )
    const excludedValues = String(excludes[0].value).split('|').filter(Boolean).map(Number)
    ensure(
        excludedValues.every((n) => Number.isSafeInteger(n) && n >= 0),
        'Regional playable exclusion list is malformed',
        ErrorCode.GameConfig,
    )
    const excluded = new Set(excludedValues)
    const areas = new Map(tables.get('world_area').map((r) => [r.id, r])),
        rules = [],
        sources = new Map(),
        totals = new Map()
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
            const play = tables.find('playable', row.expandId),
                type = play && tables.find('playable_type', play.type)
            // MapService060288c1/c4/c5 uses these exact visibility rules in
            // the client's exploration denominator, before its area filter.
            if (row.isstory === 1 || !play || excluded.has(play.type) || type?.isShowOnMap !== 1) continue
            const scoped = declaredWorldAreas(areas, map, row.worldAreaIds),
                matching = scoped && [...scoped].filter((id) => regionIds.has(id)).sort((a, b) => a - b)
            for (const id of matching ?? []) {
                const key = `${map}:${id}`
                totals.set(key, (totals.get(key) ?? 0) + 1)
            }
            if (!groups.has(row.expandId)) groups.set(row.expandId, [])
            groups.get(row.expandId).push(matching?.length ? matching : null)
        }
        for (const [id, scopes] of groups) {
            const first = scopes[0],
                same = first && scopes.every((s) => s && JSON.stringify(s) === JSON.stringify(first))
            sources.set(`${map}:${id}`, same && tables.find('playable', id) ? new Set(first) : null)
        }
    }
    const result = { rules, sources, totals }
    models.set(tables, result)
    return result
}

function readCompletions(state) {
    const root = state.regionalPlayableExploration
    if (root === undefined) return { version: 1, entries: {} }
    ensure(
        root && root.version === 1 && root.entries && typeof root.entries === 'object' && !Array.isArray(root.entries),
        'Saved regional playable ledger is malformed',
        ErrorCode.GameConfig,
    )
    for (const [key, row] of Object.entries(root.entries))
        ensure(
            row &&
                positive(row.map_id) &&
                positive(row.play_id) &&
                key === row.map_id + ':' + row.play_id &&
                Array.isArray(row.areas) &&
                row.areas.length > 0 &&
                row.areas.every(positive) &&
                new Set(row.areas).size === row.areas.length,
            'Saved regional playable receipt is malformed',
            ErrorCode.GameConfig,
        )
    return { version: 1, entries: { ...root.entries } }
}
function remember(tables, data, book, key, finish) {
    if (!finish || !positive(finish.play_id) || !positive(finish.map_id) || String(finish.play_id) !== key) {
        warn(tables, key, 'invalid-finish-record')
        return false
    }
    if (!data.rules.some((r) => r.map === finish.map_id)) return false
    const sourceKey = finish.map_id + ':' + finish.play_id
    if (book.entries[sourceKey]) return false
    const scope = data.sources.get(sourceKey)
    if (!data.sources.has(sourceKey) && tables.find('playable', finish.play_id)) return false
    if (!scope) {
        warn(tables, sourceKey, data.sources.has(sourceKey) ? 'ambiguous-or-unmapped-area' : 'no-declared-world-root')
        return false
    }
    book.entries[sourceKey] = { map_id: finish.map_id, play_id: finish.play_id, areas: [...scope] }
    return true
}
// Preserve a true old finish before the normal replay path removes it.
export function rememberRegionalPlayableFinish(tables, state, finish) {
    if (!finish) return false
    const book = readCompletions(state)
    if (!remember(tables, model(tables), book, String(finish.play_id), finish)) return false
    state.regionalPlayableExploration = book
    return true
}
export function observeRegionalPlayableExploration(tables, state, now) {
    const data = model(tables),
        book = readCompletions(state),
        counts = new Map()
    let changed = false
    for (const [key, finish] of Object.entries(state.playableFinishes ?? {}))
        changed = remember(tables, data, book, key, finish) || changed
    for (const receipt of Object.values(book.entries))
        for (const area of receipt.areas) {
            const key = receipt.map_id + ':' + area
            counts.set(key, (counts.get(key) ?? 0) + 1)
        }
    const updates = data.rules
        .map((r) => {
            const key = r.map + ':' + r.area,
                num = counts.get(key) ?? 0,
                total = data.totals.get(key) ?? 0
            const old = state.exploration?.mission_info?.find((m) => m.exploration_id === r.id)
            if ((old?.num ?? 0) > num) warn(tables, 'legacy:' + r.id, 'legacy-count-without-bound-source')
            return { id: r.id, num, total }
        })
        .filter((r) => r.total > 0)
    const delta = updateExplorationCounts(tables, state, now, updates)
    if (changed) state.regionalPlayableExploration = book
    return delta
}
