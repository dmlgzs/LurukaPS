const catalogues = new WeakMap()
export function collectingSpawners(tables) {
    let catalogue = catalogues.get(tables)
    if (!catalogue) {
        const ids = new Set(
            tables.get('world_collecting').flatMap((row) => String(row.spawnerId).split('|').map(Number)),
        )
        catalogue = Object.freeze({ has: (id) => ids.has(id) })
        catalogues.set(tables, catalogue)
    }
    return catalogue
}
