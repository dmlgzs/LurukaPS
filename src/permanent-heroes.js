const ranked = new WeakMap()

// Usable rows also include story and trial actors. Only characters with a
// talent progression can join the permanent roster.
export function isPermanentHero(tables, row) {
    if (row?.isUsable !== 1) return false
    if (!ranked.has(tables)) ranked.set(tables, new Set(tables.get('talent_rank').map((rank) => rank.heroId)))
    return ranked.get(tables).has(row.id)
}
