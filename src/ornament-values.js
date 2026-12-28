import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Numerical and localized fields now come from the same 1.0.0 table source.
export function ornamentValueTables(tables) {
    return tables
}

const levelIndexes = new WeakMap(),
    attributeIndexes = new WeakMap()

// Keep all rows for a key. Only the caller knows which duplicates are
// equivalent (refund, full upgrade costs, or multiple main attributes).
function indexLevels(tables, cache, name, field) {
    let index = cache.get(tables)
    if (index) return index
    index = new Map()
    for (const row of tables.get(name)) {
        const id = row[field]
        if (!index.has(id)) index.set(id, new Map())
        const levels = index.get(id)
        if (!levels.has(row.level)) levels.set(row.level, [])
        levels.get(row.level).push(row)
    }
    cache.set(tables, index)
    return index
}

export function ornamentLevels(tables, id) {
    return indexLevels(tables, levelIndexes, 'accessory_level', 'accessoryId').get(id)
}

export function ornamentBaseRows(tables, config, level) {
    const index = indexLevels(tables, attributeIndexes, 'accessory_main', 'groupId')
    const mains = index.get(config.mainAttr)?.get(level)
    ensure(mains?.length, 'Ornament main attributes unavailable', ErrorCode.OrnamentConfFail)
    let rows = mains
    if (config.elementAttr) {
        // GetElemAttByIdAndLv uses the first row; GetMainAttByIdAndLv uses all.
        const element = index.get(config.elementAttr)?.get(level)?.[0]
        ensure(element, 'Ornament element attributes unavailable', ErrorCode.OrnamentConfFail)
        rows = [...mains, element]
    }
    for (const row of rows) {
        const id = Number(String(row.battleInfo).split('|')[0])
        ensure(
            Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(row.value),
            'Invalid ornament base attribute',
            ErrorCode.GameConfig,
        )
    }
    return rows
}
