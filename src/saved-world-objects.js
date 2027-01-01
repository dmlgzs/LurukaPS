import { createHash } from 'node:crypto'
import { worldView, removeWorld, hasWorldDraft } from './world-object-draft.js'
import origins from '../configs/legacy-world-object-origins.json' with { type: 'json' }
import { starterProfileMode } from './starter-profile.js'
import { tableExportManifest } from './table-source.js'
import { validateDynamicWorldObject } from './world-object-aoi.js'
import { isCurrentSavedWorldObject } from './world-repairs.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const plain = (v) => v && typeof v === 'object' && !Array.isArray(v),
    positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff,
    valid = (condition, text) => ensure(condition, text, ErrorCode.GameConfig),
    digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex'),
    indexes = new WeakMap(),
    warnings = new WeakMap()
valid(
    origins.schemaVersion === 1 &&
        origins.origin === 'LOCAL' &&
        origins.scope === 'markerless-historical-static-receipt-coordinate-proof' &&
        Array.isArray(origins.identities) &&
        Array.isArray(origins.receiptTypes),
    'Invalid historical world-object identity source',
)
const historical = new Map()
for (const row of origins.identities) {
    valid(
        Array.isArray(row) &&
            row.length === 7 &&
            row.slice(0, 4).every(positive) &&
            origins.receiptTypes.includes(row[3]) &&
            row.slice(4).every((n) => Number.isSafeInteger(n) && n >= -0x80000000 && n <= 0x7fffffff),
        'Malformed historical world-object origin',
    )
    const key = row[0] + ':' + row[1]
    valid(!historical.has(key), 'Duplicate historical world-object origin')
    historical.set(key, row)
}
function currentMap(tables, map) {
    const manifest = tableExportManifest(tables)
    if (tables.find('world_city', map)?.type !== 1 || !manifest?.names.has('worldmap_' + map)) return null
    const rows = tables.get('worldmap_' + map)
    valid(Array.isArray(rows), 'Current permanent-world source is malformed')
    let byMap = indexes.get(tables)
    if (!byMap) indexes.set(tables, (byMap = new Map()))
    let cached = byMap.get(map)
    if (!cached || cached.rows !== rows || cached.length !== rows.length) {
        const entries = new Map()
        for (const row of rows) {
            valid(positive(row.id) && !entries.has(row.id), 'Current world-object identity is malformed or duplicated')
            entries.set(row.id, row)
        }
        cached = { rows, length: rows.length, entries }
        byMap.set(map, cached)
    }
    return cached.entries
}
function warn(tables, state, key, reason) {
    let seen = warnings.get(tables)
    if (!seen) warnings.set(tables, (seen = new Set()))
    const account = state.player?.basic_info?.id,
        token = `${account}:${key}:${reason}`
    if (seen.has(token)) return
    seen.add(token)
    console.warn(
        '[world-object-compatibility] ' +
            JSON.stringify({ account, key, reason, action: 'preserve-original-state-omit-current-snapshot' }),
    )
}

export function rebaseHistoricalWorldObjects(tables, state, now) {
    if (starterProfileMode(state) !== 'legacy') return []
    const records = worldView(state)
    valid(records === undefined || plain(records), 'Saved world-object storage is malformed')
    const moved = [],
        additions = {}
    for (const [key, record] of Object.entries(records ?? {})) {
        const origin = historical.get(key)
        if (!origin || record?.expand_data?.dynamic_obj) continue
        const [map, id, spawner, type, ...position] = origin,
            row = currentMap(tables, map)?.get(id)
        if (!row || row.cityId !== map || row.referObject || record.obj_id !== id) continue
        const currentSpawner = tables.find('world_spawner', row.spawnerId)
        ensure(currentSpawner, 'Current legacy-receipt spawner is missing', ErrorCode.SpawnerConfIsNull)
        if (
            !origins.receiptTypes.includes(currentSpawner.objectType) ||
            (row.spawnerId === spawner && currentSpawner.objectType === type)
        )
            continue
        const actual = String(row.position)
            .split('|')
            .map((n) => Math.round(Number(n) * 100))
        valid(actual.length === 3 && actual.every(Number.isSafeInteger), 'Current world-object position is malformed')
        if (
            actual.every((n, i) => n === position[i]) ||
            !['x', 'y', 'z'].every((axis, i) => record.pos?.[axis] === position[i])
        )
            continue
        const hash = digest(record),
            archiveKey = key + ':' + hash
        additions[archiveKey] = {
            schemaVersion: 1,
            reason: 'historical-static-coordinate-and-identity',
            map,
            objectId: id,
            historicalOrigin: [...origin],
            recordSha256: hash,
            record: structuredClone(record),
            archivedAt: now,
        }
        moved.push(key)
    }
    if (!moved.length) return []
    valid(
        positive(now) && (state.compatibilityDiagnostics === undefined || plain(state.compatibilityDiagnostics)),
        'World-object archive metadata is malformed',
    )
    const old = state.compatibilityDiagnostics?.legacyWorldObjects
    valid(old === undefined || plain(old), 'World-object historical archive is malformed')
    for (const [key, row] of Object.entries(additions))
        valid(
            !old?.[key] ||
                (plain(old[key]) &&
                    digest(old[key].record) === row.recordSha256 &&
                    digest(old[key].historicalOrigin) === digest(row.historicalOrigin)),
            'Conflicting archived world-object receipt',
        )
    state.compatibilityDiagnostics = { ...state.compatibilityDiagnostics, legacyWorldObjects: { ...additions, ...old } }
    if (hasWorldDraft(state)) for (const key of moved) removeWorld(state, key)
    else {
        const excluded = new Set(moved)
        state.worldObjects = Object.fromEntries(Object.entries(records).filter(([key]) => !excluded.has(key)))
    }
    return moved
}

export function savedWorldObjectSnapshot(tables, state, map) {
    const current = state.sharedTeamRun || state.abyssRun?.map_id === map ? null : currentMap(tables, map)
    const records = worldView(state),
        prefix = map + ':',
        objects = []
    if (current) {
        ensure(positive(map), 'Unknown dynamic-object map', ErrorCode.InvalidTarget)
        valid(records === undefined || plain(records), 'Dynamic world-object storage is malformed')
    }
    for (const key of Object.keys(records ?? {})) {
        if (!key.startsWith(prefix)) continue
        const record = records[key]
        // Validate in place without building a second, unused dynamic snapshot.
        const dynamic = record?.expand_data?.dynamic_obj
        if (current && dynamic) validateDynamicWorldObject(tables, Number(key.slice(prefix.length)), record)
        if (!isCurrentSavedWorldObject(tables, state, key)) continue
        if (current && !dynamic && current.get(Number(key.slice(prefix.length)))?.cityId !== map) {
            warn(tables, state, key, 'no-current-static-definition')
            continue
        }
        if (Object.isFrozen(record) && !Object.hasOwn(record, 'claims')) objects.push(record)
        else {
            const { claims, ...object } = record
            objects.push(object)
        }
    }
    return objects
}
