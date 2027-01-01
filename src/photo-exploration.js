import { createHash } from 'node:crypto'
import source from '../configs/current-photo-exploration-sources.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { completeExplorationMissions, matchesExplorationRegion } from './exploration-progress.js'
import { worldInteractionRange } from './world-interaction-range.js'
import { observeArtifactSource } from './source-diagnostics.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    hash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s),
    models = new WeakMap(),
    warned = new WeakMap()
function warn(tables, key, reason) {
    if (!warned.has(tables)) warned.set(tables, new Set())
    if (warned.get(tables).has(key + ':' + reason)) return
    warned.get(tables).add(key + ':' + reason)
    console.warn('[photo-exploration] ' + JSON.stringify({ event: reason, key }))
}
// OnCaptured (06039bc8) reports the scene and playable root. Keep the
// original asset evidence and receipt hashes for previously mapped roots.
function* photoSources(tables) {
    for (const p of source.sources) {
        const graph = source.graphs.find((r) => r.id === p.blueprint_id)
        ensure(
            positive(p.blueprint_id) &&
                hash(p.asset_sha256) &&
                graph &&
                hash(graph.sha256) &&
                tables.find('world_blueprint', p.blueprint_id)?.path ===
                    graph.path.replace('Assets/ResourcesAssets/', ''),
            'Photo exploration blueprint is malformed',
            ErrorCode.GameConfig,
        )
        yield [p, graph.sha256]
    }
    const mapped = new Set(source.sources.map((p) => p.mission_id))
    for (const goal of tables.get('explore')) {
        if (mapped.has(goal.id) || !String(goal.condition).startsWith('13059|')) continue
        const [, map, id] = goal.condition.split('|').map(Number)
        ensure(positive(map) && positive(id), 'Invalid photo exploration selector', ErrorCode.GameConfig)
        const root = tables.find('worldmap_' + map, id)
        const play = root && tables.find('playable', root.expandId)
        ensure(
            play && play.position === root.position && root.worldAreaIds === String(goal.areaid),
            'Photo exploration root is not bound to its area and playable',
            ErrorCode.GameConfig,
        )
        yield [
            {
                mission_id: goal.id,
                map_id: map,
                obj_id: id,
                play_id: play.id,
                spawner_id: root.spawnerId,
                position: root.position,
                world_area_ids: root.worldAreaIds,
            },
            null,
        ]
    }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    ensure(
        source.schemaVersion === 1 &&
            observeArtifactSource('photo-exploration.js:source', () => source) &&
            source.origin === 'CURRENT_CLIENT_STATIC' &&
            source.conditionId === 13059 &&
            hash(source.manifestSha256) &&
            Array.isArray(source.graphs) &&
            Array.isArray(source.sources),
        'Photo exploration source catalogue is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        tables.find('common_condition', source.conditionId)?.name === 'CertainPhotoTimes',
        'Photo exploration condition changed',
        ErrorCode.GameConfig,
    )
    const byKey = new Map(),
        missions = new Set()
    for (const [p, graphHash] of photoSources(tables)) {
        const goal = tables.find('explore', p.mission_id),
            world = tables.find('worldmap_' + p.map_id, p.obj_id),
            play = tables.find('playable', p.play_id),
            key = p.map_id + ':' + p.obj_id
        ensure(
            [p.mission_id, p.map_id, p.obj_id, p.play_id, p.spawner_id].every(positive) &&
                !byKey.has(key) &&
                !missions.has(p.mission_id),
            'Photo exploration source identity is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            goal?.condition === `13059|${p.map_id}|${p.obj_id}|1` &&
                goal.exploreType === 4 &&
                matchesExplorationRegion(tables, goal, p.map_id) &&
                goal.kibo === String(p.obj_id) &&
                world?.cityId === p.map_id &&
                world.isstory === 0 &&
                world.spawnerId === p.spawner_id &&
                world.expandId === p.play_id &&
                world.position === p.position &&
                world.worldAreaIds === p.world_area_ids &&
                tables.find('world_spawner', world.spawnerId)?.objectType === 101 &&
                play?.type === 22,
            'Photo exploration source no longer matches current tables',
            ErrorCode.GameConfig,
        )
        const coords = world.position.split('|').map(Number),
            range = play.range || tables.find('playable_type', play.type)?.range
        ensure(
            coords.length === 3 && coords.every(Number.isFinite) && Number.isFinite(range) && range > 0,
            'Photo exploration position or range is unavailable',
            ErrorCode.GameConfig,
        )
        byKey.set(key, {
            ...p,
            position: coords.map((n) => Math.round(n * 100)),
            range: range * 100,
            source_hash: createHash('sha256')
                .update(JSON.stringify([p, graphHash]))
                .digest('hex'),
        })
        missions.add(p.mission_id)
    }
    models.set(tables, byKey)
    return byKey
}
function ledger(state) {
    const old = state.photoExploration
    if (old === undefined) return { version: 1, entries: {} }
    ensure(
        old && old.version === 1 && old.entries && typeof old.entries === 'object' && !Array.isArray(old.entries),
        'Photo exploration ledger is malformed',
        ErrorCode.GameConfig,
    )
    for (const [key, r] of Object.entries(old.entries))
        ensure(
            r &&
                [r.map_id, r.obj_id, r.play_id, r.mission_id].every(positive) &&
                key === r.map_id + ':' + r.obj_id &&
                uint(r.time) &&
                hash(r.source_hash),
            'Photo exploration receipt is malformed',
            ErrorCode.GameConfig,
        )
    return { version: 1, entries: { ...old.entries } }
}
export function observePhotoExploration(tables, state, now) {
    const sources = model(tables),
        book = ledger(state),
        facts = []
    for (const [key, receipt] of Object.entries(book.entries)) {
        const current = sources.get(key)
        if (
            !current ||
            receipt.source_hash !== current.source_hash ||
            receipt.play_id !== current.play_id ||
            receipt.mission_id !== current.mission_id
        ) {
            warn(tables, key, 'source-no-longer-matches')
            continue
        }
        facts.push({ id: current.mission_id, num: 1 })
    }
    return completeExplorationMissions(tables, state, now, facts)
}
export function recordPhotoExploration(c, r) {
    if (r.key !== source.conditionId) return false
    const args = r.args ?? []
    ensure(
        args.length === 3 && args.every(uint) && args[0] > 0 && args[2] === 1,
        'Invalid photo exploration arguments',
        ErrorCode.InvalidArgument,
    )
    const [map, id] = args
    //0602d4f7 explicitly returns0 after the local playable unit is gone.
    // A late screenshot callback has no source and must not award progress.
    if (id === 0) {
        warn(c.tables, String(map), 'capture-source-already-gone')
        return true
    }
    const key = map + ':' + id,
        origin = model(c.tables).get(key)
    ensure(
        map === c.state.world.map_id,
        'Photo exploration player is not in the reported map',
        ErrorCode.PlayerNotInMap,
    )
    ensure(origin, 'Photo exploration object has no admitted source', ErrorCode.InvalidArgument)
    const book = ledger(c.state),
        old = book.entries[key]
    if (
        old?.source_hash === origin.source_hash &&
        old.play_id === origin.play_id &&
        old.mission_id === origin.mission_id
    )
        return true
    const run = c.state.playableRuns?.[origin.play_id]
    ensure(
        run?.play_id === origin.play_id && run.map_id === map && [1, 2].includes(run.status),
        'Photo exploration playable is not started',
        ErrorCode.PlayableNotStart,
    )
    const pos = c.state.world.pos,
        axes = ['x', 'y', 'z']
    ensure(
        axes.every((a) => Number.isSafeInteger(pos?.[a])),
        'Photo exploration player position is malformed',
        ErrorCode.GameConfig,
    )
    const distance = axes.reduce((n, a, i) => n + (pos[a] - origin.position[i]) ** 2, 0)
    ensure(
        distance <= worldInteractionRange(origin.range) ** 2,
        'Photo exploration interaction is too far away',
        ErrorCode.InteractDistanceTooFar,
    )
    // Current PagePhotographPoint0602d4f5 sends this only from OnCaptured.
    // The server verifies its declared active source, not screenshot pixels.
    book.entries[key] = {
        map_id: map,
        obj_id: id,
        play_id: origin.play_id,
        mission_id: origin.mission_id,
        source_hash: origin.source_hash,
        time: c.now,
    }
    c.state.photoExploration = book
    const progress = observePhotoExploration(c.tables, c.state, c.now)
    if (progress) c.pushBefore('CSProtoWorldExplorationSync', progress)
    return true
}
