import { createHash } from 'node:crypto'
import { worldView } from './world-object-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { declaredWorldAreas } from './world-area-membership.js'
import { updateExplorationCounts, matchesExplorationRegion } from './exploration-progress.js'
import { isNormalStarterProfile } from './starter-profile.js'

const models = new WeakMap(),
    warned = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const marker = 'regional_puzzle_source_v1'
function warn(tables, key, reason) {
    if (!warned.has(tables)) warned.set(tables, new Set())
    if (warned.get(tables).has(key + ':' + reason)) return
    warned.get(tables).add(key + ':' + reason)
    console.warn('[regional-exploration] ' + JSON.stringify({ event: 'unresolved-puzzle-source', key, reason }))
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    ensure(
        tables.find('common_condition', 13125)?.name === 'RegionAreaPuzzleTimes',
        'Regional puzzle condition changed',
        ErrorCode.GameConfig,
    )
    const areas = new Map(tables.get('world_area').map((r) => [r.id, r])),
        rules = [],
        sources = new Map(),
        totals = new Map()
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('13125|')) continue
        const p = row.condition.split('|').map(Number)
        ensure(
            p.length === 5 &&
                p.every(positive) &&
                matchesExplorationRegion(tables, row, p[1]) &&
                row.areaid === p[2] &&
                areas.get(p[2])?.sceneId === p[1] &&
                String(row.fillerspawner) === String(p[3]),
            'Invalid regional puzzle selectors',
            ErrorCode.GameConfig,
        )
        ensure(p[4] === 1, 'Regional puzzle repeated-count conditions are not implemented', ErrorCode.FunctionClosed)
        rules.push({ id: row.id, map: p[1], area: p[2], type: p[3] })
    }
    for (const map of new Set(rules.map((r) => r.map))) {
        const scopedRules = rules.filter((r) => r.map === map),
            types = new Set(scopedRules.map((r) => r.type))
        for (const row of tables.get('worldmap_' + map)) {
            const spawner = tables.find('world_spawner', row.spawnerId)
            // Native MapService060288c4 excludes story roots for every type;
            // its playable visibility/type filters apply only to type101.
            if (row.cityId !== map || row.isstory === 1 || !types.has(spawner?.objectType)) continue
            const membership = declaredWorldAreas(areas, map, row.worldAreaIds),
                matched = scopedRules.filter((r) => r.type === spawner.objectType && membership?.has(r.area))
            if (!matched.length) continue
            const coordinates = String(row.position).split('|').map(Number)
            ensure(
                positive(row.id) && coordinates.length === 3 && coordinates.every(Number.isFinite),
                'Regional puzzle source is malformed',
                ErrorCode.GameConfig,
            )
            const key = map + ':' + row.id
            ensure(!sources.has(key), 'Duplicate regional puzzle root', ErrorCode.GameConfig)
            const hash = createHash('sha256')
                .update(
                    JSON.stringify([
                        map,
                        row.id,
                        spawner.id,
                        spawner.objectType,
                        spawner.resourceId,
                        row.expandId,
                        row.blueprint || spawner.blueprint,
                        row.fsm || spawner.fsm,
                        coordinates,
                        [...membership].sort((a, b) => a - b),
                    ]),
                )
                .digest('hex')
            sources.set(key, {
                map,
                id: row.id,
                type: spawner.objectType,
                oneTime: !row.initialCompleteState && !spawner.spawnerReborn,
                hash,
                pos: coordinates.map((n) => Math.round(n * 100)),
                areas: matched.map((r) => r.area),
                goals: matched.map((r) => r.id),
            })
            for (const rule of matched) totals.set(rule.id, (totals.get(rule.id) ?? 0) + 1)
        }
    }
    const result = { rules, sources, totals }
    models.set(tables, result)
    return result
}
function readLedger(state) {
    const ledger = state.regionalPuzzleExploration
    if (ledger === undefined) return { version: 1, entries: {} }
    ensure(
        ledger &&
            ledger.version === 1 &&
            ledger.entries &&
            typeof ledger.entries === 'object' &&
            !Array.isArray(ledger.entries),
        'Saved regional puzzle ledger is malformed',
        ErrorCode.GameConfig,
    )
    for (const [key, row] of Object.entries(ledger.entries))
        ensure(
            row &&
                positive(row.map_id) &&
                positive(row.obj_id) &&
                positive(row.type) &&
                key === row.map_id + ':' + row.obj_id &&
                /^[a-f0-9]{64}$/.test(row.source_hash) &&
                Array.isArray(row.areas) &&
                row.areas.length > 0 &&
                row.areas.every(positive) &&
                new Set(row.areas).size === row.areas.length,
            'Saved regional puzzle receipt is malformed',
            ErrorCode.GameConfig,
        )
    return { version: 1, entries: { ...ledger.entries } }
}
function remember(book, key, source) {
    if (book.entries[key]) return false
    book.entries[key] = {
        map_id: source.map,
        obj_id: source.id,
        type: source.type,
        source_hash: source.hash,
        areas: [...source.areas],
    }
    return true
}
// A 9103 reset can contain a fuller snapshot than the initial area.
// Establish ownership with an actual ENTER in the same capture first.
function* capturedSceneObjects(tables, uid, streams, firstOnly) {
    let map
    for (const stream of streams) {
        for (const { name, data: msg } of stream) {
            if (name !== 'CSProtoWorldMapSync') continue
            const info = msg.map_info
            if (msg.cmd === 6 || msg.cmd === 49 || msg.cmd === 256) {
                if (map && firstOnly) return
                map = undefined
                if (
                    msg.cmd !== 256 ||
                    msg.creator_id !== uid ||
                    msg.player_id !== uid ||
                    !info?.players?.some((p) => p.player_id === uid) ||
                    (info.creator_id && info.creator_id !== uid) ||
                    (info.map_id && info.map_id !== msg.map_id) ||
                    tables.find('world_city', msg.map_id)?.type !== 1
                )
                    continue
                map = msg.map_id
            }
            if (!map || msg.map_id !== map || msg.creator_id !== uid || !info) continue
            if (msg.cmd === 5) {
                // RESET is broadcast with player_id zero and explicit map ownership.
                if (info.creator_id !== uid || info.map_id !== map || (msg.player_id && msg.player_id !== uid)) continue
            } else if (msg.cmd === 1) {
                if ((info.creator_id && info.creator_id !== uid) || (info.map_id && info.map_id !== map)) continue
            } else if (msg.cmd !== 256) continue
            for (const obj of info.objs ?? []) yield { map, obj }
        }
    }
}

// 9125 has totals only. Bind a root only when the owner's scene shows a
// permanent, pre-login collection. Neither a component nor a later pickup
// proves a prior reward. Optional files may fill gaps but never displace
// the login's own evidence.
export function restoreCapturedRegionalPuzzles(tables, state, capture, uid, at) {
    if (!positive(at) || !positive(uid) || !state.exploration?.mission_info?.length) return
    const data = model(tables),
        totals = new Map(state.exploration.mission_info.map((row) => [row.exploration_id, row.num]))
    const candidates = new Map(),
        primary = new Map(),
        combined = new Map()
    function collect(streams, supplemental) {
        for (const { map, obj } of capturedSceneObjects(tables, uid, streams, !supplemental)) {
            if (
                obj.active !== false ||
                obj.complete !== true ||
                obj.across_day !== true ||
                !positive(obj.time) ||
                obj.time > at ||
                obj.next_time ||
                obj.expand_data?.dynamic_obj ||
                obj.gm_level ||
                obj.gm_dungeon_id ||
                obj.gm_dungeon_group_idx
            )
                continue
            const key = map + ':' + obj.obj_id,
                source = data.sources.get(key)
            if (!source?.oneTime || candidates.has(key) || state.worldObjects?.[key]) continue
            candidates.set(key, { source, time: obj.time, supplemental })
            for (const id of source.goals) {
                combined.set(id, (combined.get(id) ?? 0) + 1)
                if (!supplemental) primary.set(id, combined.get(id))
            }
        }
    }
    collect([capture.login, capture.later], false)
    for (const stream of capture.puzzleScenes ?? []) collect([stream], true)
    if (!candidates.size) return
    const book = readLedger(state)
    for (const [key, { source, time, supplemental }] of candidates) {
        const seen = supplemental ? combined : primary
        if (
            !source.goals.every(
                (id) =>
                    positive(totals.get(id)) && seen.get(id) <= totals.get(id) && totals.get(id) <= data.totals.get(id),
            )
        )
            continue
        if (!remember(book, key, source)) continue
        const [x, y, z] = source.pos
        ;(state.worldObjects ??= {})[key] = {
            obj_id: source.id,
            active: false,
            complete: true,
            time,
            across_day: true,
            pos: { x, y, z },
            claims: { complete: true, [marker]: source.hash },
        }
        state.regionalPuzzleExploration = book
    }
}

// Only the accepted final root pickup can create a current-version receipt.
// Component states/children, reset snapshots and already-claimed replays cannot.
export function recordRegionalPuzzleCompletion(tables, state, row, before, record, pending) {
    if (before.complete || before.claimed || !record.complete || !record.claims?.complete) return pending
    const key = state.world.map_id + ':' + row.id,
        source = model(tables).sources.get(key)
    if (!source) return pending
    record.claims[marker] = source.hash
    // One validated copy per 9133 batch, published after the final pickup.
    const book = pending ?? readLedger(state)
    return remember(book, key, source) ? book : pending
}

function recoverPuzzleReceipts(tables, state, data, book) {
    const objects = worldView(state)
    if (!objects) return false
    let changed = false
    for (const [key, source] of data.sources) {
        const record = objects[key]
        if (book.entries[key] || !record?.complete || !record.claims?.complete) continue
        const stamped = record.claims[marker]
        // Normal starter markers are written only by the1.0.0 new-account
        // factory. Exact server-owned position and a paid final claim qualify
        // its pre-ledger receipts; markerless CBT3 object IDs are not evidence.
        const currentReceipt =
            stamped === source.hash ||
            (stamped === undefined &&
                isNormalStarterProfile(state) &&
                record.obj_id === source.id &&
                source.pos.every((n, i) => record.pos?.[['x', 'y', 'z'][i]] === n))
        if (!currentReceipt) {
            warn(tables, key, stamped === undefined ? 'unqualified-legacy-claim' : 'source-fingerprint-changed')
            continue
        }
        changed = remember(book, key, source) || changed
    }
    return changed
}
export function observeRegionalPuzzleExploration(tables, state, now, pending) {
    const data = model(tables),
        book = pending ?? readLedger(state),
        counts = new Map()
    // Login recovers legacy receipts. Live pickups already carry the exact
    // roots accepted in this transaction, even for multi-object requests.
    const changed = !!pending || recoverPuzzleReceipts(tables, state, data, book)
    for (const [key, receipt] of Object.entries(book.entries)) {
        const source = data.sources.get(key)
        if (
            !source ||
            source.hash !== receipt.source_hash ||
            source.type !== receipt.type ||
            source.areas.length !== receipt.areas.length ||
            source.areas.some((area, i) => area !== receipt.areas[i])
        ) {
            warn(tables, key, 'saved-source-no-longer-matches')
            continue
        }
        for (const id of source.goals) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const delta = updateExplorationCounts(
        tables,
        state,
        now,
        data.rules
            .map((r) => ({ id: r.id, num: counts.get(r.id) ?? 0, total: data.totals.get(r.id) ?? 0 }))
            .filter((r) => r.total > 0),
        (id) => warn(tables, 'legacy:' + id, 'legacy-count-without-bound-source'),
    )
    if (changed) state.regionalPuzzleExploration = book
    return delta
}
