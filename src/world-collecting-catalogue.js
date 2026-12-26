const catalogues = new WeakMap()
export function collectingSpawners(tables) {
    let catalogue = catalogues.get(tables)
    if (!catalogue) {
        const rows = new Map()
        for (const row of tables.get('world_collecting')) {
            for (const id of new Set(String(row.spawnerId).split('|').map(Number))) {
                if (!rows.has(id)) rows.set(id, [])
                rows.get(id).push(row)
            }
        }
        for (const entries of rows.values()) Object.freeze(entries)
        catalogue = Object.freeze({ has: (id) => rows.has(id), get: (id) => rows.get(id) })
        catalogues.set(tables, catalogue)
    }
    return catalogue
}
