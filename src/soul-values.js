export function soulEssenceValue(tables, config, level) {
    return tables.find('soulessence_value', config.attribute * 1000 + level)
}

// Share only table rows. A table reload replaces the source array, and
// character-specific rank limits and selected skills are always recomputed.
const rankGroups = new WeakMap(),
    gradeGroups = new WeakMap()
export function soulRankRows(tables, id) {
    const source = tables.get('soulessence_rank')
    let groups = rankGroups.get(source)
    if (!groups) {
        groups = Map.groupBy(source, (row) => row.relatedId)
        for (const rows of groups.values()) rows.sort((a, b) => a.rank - b.rank)
        rankGroups.set(source, groups)
    }
    return groups.get(id) ?? []
}
export function soulGradeRows(tables, id) {
    const source = tables.get('soulessence_grade')
    let groups = gradeGroups.get(source)
    if (!groups) {
        groups = Map.groupBy(source, (row) => row.soulessenceId)
        gradeGroups.set(source, groups)
    }
    return groups.get(id) ?? []
}
