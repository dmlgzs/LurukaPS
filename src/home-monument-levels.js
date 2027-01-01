// build_id to level rows. The 1.0 export ships this table empty.
const catalogues = new WeakMap()
export function monumentLevels(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const result = new Map()
    for (const row of tables.get('home_building_achievement') ?? []) {
        if (!result.has(row.build_id)) result.set(row.build_id, new Map())
        result.get(row.build_id).set(row.lv, row)
    }
    const value = result.size ? result : null
    catalogues.set(tables, value)
    return value
}
