import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Static JSON table snapshots only; dynamic enemy/scene state is not cached.
const difficultyIndices = new WeakMap(),
    defaults = new WeakMap()

export function enemyDifficultyLevel(tables, group, difficulty, map) {
    const rows = tables.get('world_difficulty_obj_level')
    let index = difficultyIndices.get(rows)
    if (index === undefined) {
        index = new Map()
        for (const row of rows) {
            // Keep the old find/error timing for malformed table snapshots.
            if (!row || typeof row !== 'object') {
                index = null
                break
            }
            let branch = index
            for (const key of [row.groupid, row.difficultLv]) {
                if (!branch.has(key)) branch.set(key, new Map())
                branch = branch.get(key)
            }
            if (!branch.has(row.mapid)) branch.set(row.mapid, row)
        }
        difficultyIndices.set(rows, index)
    }
    if (index && ![group, difficulty, map].some(Number.isNaN))
        return index.get(group)?.get(difficulty)?.get(map)?.monsterLevel
    return rows.find((row) => row.groupid === group && row.difficultLv === difficulty && row.mapid === map)
        ?.monsterLevel
}

// The monster's resolved level, not the map's difficulty number, selects
// this inclusive band. Index the static source, never an actor or a roll.
const dropBands = new WeakMap()
export function worldEnemyBand(tables, type, level) {
    const rows = tables.get('world_difficulty_drop')
    let index = dropBands.get(rows)
    if (!index || index.length !== rows.length) {
        const groups = new Map()
        for (const row of rows) {
            const key = row.monsterType
            if (!groups.has(key)) groups.set(key, { ranges: [], levels: new Map() })
            groups.get(key).ranges.push(row)
        }
        index = { length: rows.length, groups }
        dropBands.set(rows, index)
    }
    const group = index.groups.get(type)
    if (!group) return
    if (group.levels.has(level)) return group.levels.get(level)
    let match
    for (const row of group.ranges) {
        if (!(row.lowLevel <= level && level <= row.topLevel)) continue
        ensure(!match, 'Overlapping world enemy reward bands', ErrorCode.GameConfig)
        match = row
    }
    if (match) group.levels.set(level, match)
    return match
}

export function defaultMonsterLevel(tables) {
    const rows = tables.get('game')
    if (!defaults.has(rows)) defaults.set(rows, rows.find((row) => row.title === 'DEFAULT_MONSTER_LEVEL') ?? null)
    return Number(defaults.get(rows)?.value ?? 1)
}
