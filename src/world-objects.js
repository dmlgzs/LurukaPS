import { ErrorCode } from './error-codes.js'
import fs from 'node:fs'
import path from 'node:path'
import { ensure } from './handlers/common.js'
import { tableExportManifest } from './table-source.js'
// Catalogs for different maps and settlement paths often borrow the same
// drop table. Index that exact source once, including directory overrides.
const dropIndexes = new WeakMap()
export function dropRowsFor(rows, id) {
    let index = dropIndexes.get(rows)
    if (!index || index.length !== rows.length) {
        index = { length: rows.length, groups: new Map() }
        for (const row of rows) {
            const key = row.dropId
            const group = index.groups.get(key)
            if (group) group.push(row)
            else index.groups.set(key, [row])
        }
        dropIndexes.set(rows, index)
    }
    return index.groups.get(id) ?? []
}
export class WorldObjectCatalog {
    constructor(tables, directory = undefined) {
        this.tables = tables
        this.directory = directory
        this.cache = new Map()
        this.indexes = new Map()
    }
    // Optional static lookup for readers that also handle dynamic sources.
    // Only a complete export proves absence. Never cache a read error as an
    // empty scene, and do not pre-empt a scoped directory override.
    staticMapName(map) {
        const name = 'worldmap_' + map
        const manifest = this.directory === undefined && tableExportManifest(this.tables)
        return manifest && !manifest.names.has(name) ? null : name
    }
    get(name) {
        if (!this.cache.has(name)) {
            const file = this.directory === undefined ? undefined : path.join(this.directory, name + '.json')
            this.cache.set(
                name,
                file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : this.tables.get(name),
            )
        }
        return this.cache.get(name)
    }
    find(name, id) {
        if (!this.indexes.has(name)) {
            const rows = this.get(name)
            // Daily resets, encounter replay and AOI share only the exact same
            // source. Directory overrides keep their own strict-key lookup.
            if (this.tables.indexById && this.tables.cache?.get(name) === rows)
                this.indexes.set(name, this.tables.indexById(name))
            else this.indexes.set(name, new Map(rows.map((r) => [r.id, r])))
        }
        return this.indexes.get(name).get(id)
    }
    // WorldMapMgr.CreateWorldMapUnit dispatches by spawner type before
    // interpreting expandId. Enemy groups and resources reuse these IDs.
    playableObjects(map, id) {
        this.playableMaps ??= new Map()
        let index = this.playableMaps.get(map)
        if (!index) {
            const name = this.staticMapName(map)
            if (!name) return []
            index = { byId: new Map(), missing: new Set() }
            for (const row of this.get(name)) {
                const key = row.expandId
                if (row.cityId !== map || !key) continue
                const spawner = this.find('world_spawner', row.spawnerId)
                if (!spawner) index.missing.add(key)
                else if (spawner.objectType === 101) {
                    if (!index.byId.has(key)) index.byId.set(key, [])
                    index.byId.get(key).push(row)
                }
            }
            this.playableMaps.set(map, index)
        }
        const matches = index.byId.get(id)
        ensure(matches || !index.missing.has(id), 'Playable world spawner is unavailable', ErrorCode.SpawnerConfIsNull)
        return matches ?? []
    }
    object(map, id) {
        ensure(Number.isInteger(map) && map > 0 && Number.isInteger(id) && id > 0, 'Invalid world object')
        // A display-only scene such as 6304012 ships without an object table.
        const name = this.staticMapName(map),
            row = name && this.find(name, id)
        ensure(row && row.cityId === map, 'Object is not in current map')
        const spawner = this.find('world_spawner', row.spawnerId)
        ensure(spawner, 'World spawner missing', ErrorCode.SpawnerConfIsNull)
        const position = String(row.position).split('|').map(Number)
        ensure(
            position.length === 3 && position.every(Number.isFinite),
            'World object position missing',
            ErrorCode.GameConfig,
        )
        return {
            row,
            spawner,
            pos: {
                x: Math.round(position[0] * 100),
                y: Math.round(position[1] * 100),
                z: Math.round(position[2] * 100),
            },
        }
    }
    drops(id, randomInt, budget = { count: 0 }, stack = []) {
        ensure(stack.length < 16 && !stack.includes(id), 'Recursive world drop configuration', ErrorCode.GameConfig)
        const rows = dropRowsFor(this.get('drop'), id)
        ensure(rows.length, 'Unknown world drop', ErrorCode.GameConfig)
        const groups = new Map()
        for (const row of rows) {
            ensure(
                !row.tacticsGroup &&
                    !row.tacticsWeight &&
                    !row.tacticsValue &&
                    (!row.allowanceValue || budget.allowance),
                'World drop tactics are not implemented',
                ErrorCode.FunctionClosed,
            )
            if (!groups.has(row.dropGroupId)) groups.set(row.dropGroupId, [])
            groups.get(row.dropGroupId).push(row)
        }
        const rewards = []
        for (const [groupId, choices] of groups) {
            const total = choices.reduce((n, r) => n + r.weight, 0)
            ensure(
                choices.every((r) => Number.isSafeInteger(r.weight) && r.weight >= 0) && Number.isSafeInteger(total),
                'Invalid drop weight',
                ErrorCode.GameConfig,
            )
            if (!total) {
                ensure(
                    choices.every((r) => r.type === 0),
                    'Empty world drop pool',
                    ErrorCode.GameConfig,
                )
                continue
            }
            const promised = choices.filter((row) => row.allowanceValue),
                key = `${id}:${groupId}`
            ensure(
                promised.length <= 1 && promised.every((row) => Number.isSafeInteger(row.allowanceValue) && row.weight),
                'Invalid drop allowance',
                ErrorCode.GameConfig,
            )
            let draw = randomInt(total),
                selected
            for (const row of choices) {
                draw -= row.weight
                if (draw < 0) {
                    selected = row
                    break
                }
            }
            if (promised.length) {
                // "Within six" makes the sixth draw certain after five misses.
                const misses = budget.allowance[key] ?? 0
                if (misses + 1 >= promised[0].allowanceValue) selected = promised[0]
                budget.allowance[key] = selected === promised[0] ? 0 : misses + 1
            }
            if (selected.type === 0) continue
            ensure(
                Number.isSafeInteger(selected.minValue) &&
                    Number.isSafeInteger(selected.maxValue) &&
                    selected.minValue >= 0 &&
                    selected.maxValue >= selected.minValue,
                'Invalid drop quantity',
                ErrorCode.GameConfig,
            )
            const count = selected.minValue + randomInt(selected.maxValue - selected.minValue + 1)
            if (!count) continue
            if (selected.type === 27) {
                ensure(count <= 512, 'Drop roll limit', ErrorCode.GameConfig)
                for (let i = 0; i < count; i++)
                    rewards.push(...this.drops(selected.itemId, randomInt, budget, [...stack, id]))
            } else {
                ensure(++budget.count <= 4096, 'Drop result limit', ErrorCode.GameConfig)
                rewards.push({ itemtype: selected.type, itemid: selected.itemId, itemnum: count })
            }
        }
        const merged = new Map()
        for (const r of rewards) {
            const key = `${r.itemtype}:${r.itemid}`,
                old = merged.get(key)
            if (old) old.itemnum += r.itemnum
            else merged.set(key, { ...r })
        }
        return [...merged.values()]
    }
}
