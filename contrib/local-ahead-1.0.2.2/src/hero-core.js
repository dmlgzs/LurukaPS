// Generic hero core-row identity checks. The client hero tables are the only
// authority: a character id that appears in several related tables but has no
// row in hero/hero_clothing/hero_grade cannot be spawned or granted.
// No hero id is special-cased here (104001 is just one current example).

// Related tables that carry a character config id (not unit/model ids).
const RELATED_TABLES = [
    'hero_grade',
    'hero_clothing',
    'hero_interim',
    'hero_rank',
    'hero_favorability_info',
    'hero_grade_effect',
]
// Columns whose value is a character config id. Excludes unitId/model ids.
const ID_COLUMNS = new Set(['heroid', 'hero', 'hero_id'])
// The core tables a client character must have to be usable.
const CORE = [
    ['hero', 'id'],
    ['hero_clothing', 'hero'],
    ['hero_grade', 'heroId'],
]

const indexes = new WeakMap()

function identityIndex(tables) {
    if (indexes.has(tables)) return indexes.get(tables)
    const index = new Map()
    for (const name of RELATED_TABLES) {
        let rows
        try {
            rows = tables.get(name)
        } catch {
            continue
        }
        if (!Array.isArray(rows)) continue
        for (const row of rows) {
            if (!row || typeof row !== 'object') continue
            for (const [column, value] of Object.entries(row)) {
                if (!ID_COLUMNS.has(String(column).toLowerCase())) continue
                const id = Number(value)
                if (!Number.isSafeInteger(id) || id <= 0) continue
                let seen = index.get(id)
                if (!seen) index.set(id, (seen = new Set()))
                seen.add(name)
            }
        }
    }
    indexes.set(tables, index)
    return index
}

// Returns null when the id is not a multi-table character identity or is
// complete; otherwise { id, seen, missing }. Never invents a row.
export function heroCoreGap(tables, id) {
    const key = Number(id)
    if (!Number.isSafeInteger(key) || key <= 0) return null
    const seen = identityIndex(tables).get(key)
    if (!seen || seen.size < 2) return null
    const missing = []
    for (const [name, column] of CORE) {
        let rows
        try {
            rows = tables.get(name)
        } catch {
            missing.push(name)
            continue
        }
        if (!Array.isArray(rows) || !rows.some((row) => Number(row?.[column]) === key)) missing.push(name)
    }
    return missing.length ? { id: key, seen: [...seen].sort(), missing } : null
}

// All identities with a core gap, for GM catalogues and diagnostics.
export function heroCoreGaps(tables) {
    const out = []
    for (const id of identityIndex(tables).keys()) {
        if (identityIndex(tables).get(id).size < 2) continue
        const gap = heroCoreGap(tables, id)
        if (gap) out.push(gap)
    }
    return out.sort((a, b) => a.id - b.id)
}

export function heroCoreGapText(gap) {
    return `hero ${gap.id}: missing ${gap.missing.join(',')} (present in ${gap.seen.join(',')})`
}
