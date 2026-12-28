// Read-only view shared by pet and equipment lookups. Index by level first
// so callers checking level 1 need only one map for all skill IDs.
const bySource = new WeakMap()
export function skillLevelIndex(tables) {
    const source = tables.get('skill_level')
    let levels = bySource.get(source)
    if (!levels) {
        levels = new Map()
        for (const row of source) {
            if (!levels.has(row.level)) levels.set(row.level, new Map())
            levels.get(row.level).set(row.skillId, row)
        }
        bySource.set(source, levels)
    }
    return levels
}
