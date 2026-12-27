import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Cache only table data. A pet, its level or an accumulator must not survive
// the request. Scope validation to the battle_info array used by this provider.
const catalogs = new WeakMap()
const empty = Object.freeze([])
export function petAttributePairs(tables, row, field) {
    const source = row?.[field]
    if (source == null || source === '') return empty
    const battle = tables.get('battle_info')
    let catalog = catalogs.get(battle)
    if (!catalog) {
        catalog = { ids: new Set(battle.map((r) => r.attrVal)), rows: new WeakMap() }
        catalogs.set(battle, catalog)
    }
    const previous = catalog.rows.get(row)
    if (previous?.source === source && previous.field === field) return previous.pairs
    const soul = field === 'attrSumParam'
    const pairs = []
    for (const token of String(source).split('|')) {
        if (!token) continue
        const pair = token.split('#').map(Number)
        const [id, value] = pair
        ensure(
            pair.length === 2 &&
                Number.isInteger(id) &&
                (!soul || id > 0) &&
                catalog.ids.has(id) &&
                Number.isSafeInteger(value),
            soul ? 'Invalid cumulative star-soul attributes' : 'Invalid numeric gene attribute',
            soul ? ErrorCode.PetSoulLinkConfig : ErrorCode.GeneConfIsNull,
        )
        if (soul)
            ensure(!pairs.some(([key]) => key === id), 'Duplicate star-soul attribute', ErrorCode.PetSoulLinkConfig)
        pairs.push(Object.freeze(pair))
    }
    catalog.rows.set(row, { source, field, pairs: Object.freeze(pairs) })
    return pairs
}
