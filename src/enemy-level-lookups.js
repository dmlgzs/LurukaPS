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

export function defaultMonsterLevel(tables) {
    const rows = tables.get('game')
    if (!defaults.has(rows)) defaults.set(rows, rows.find((row) => row.title === 'DEFAULT_MONSTER_LEVEL') ?? null)
    return Number(defaults.get(rows)?.value ?? 1)
}
