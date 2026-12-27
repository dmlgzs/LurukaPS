import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// AttributeManager.ParseFavorabilityAttByHero sums the reached rows. The
// 10006 module 0 captures use the same flat bonuses, separate from pet favor.
const catalogs = new WeakMap()
const empty = Object.freeze([])
export function heroFavorRows(tables, heroId) {
    const rows = tables.get('hero_favorability_info')
    let catalog = catalogs.get(rows)
    if (!catalog) {
        ensure(Array.isArray(rows), 'Malformed hero favorability reward table', ErrorCode.GameConfig)
        catalog = new Map()
        for (const row of rows) {
            ensure(row && typeof row === 'object', 'Malformed hero favorability reward table', ErrorCode.GameConfig)
            if (!catalog.has(row.heroId)) catalog.set(row.heroId, [])
            catalog.get(row.heroId).push(row)
        }
        for (const group of catalog.values())
            Object.freeze(group.sort((a, b) => a.favorabilityLevel - b.favorabilityLevel))
        catalogs.set(rows, catalog)
    }
    return catalog.get(heroId) ?? empty
}
export function heroFavorAttributes(tables, heroId, level) {
    if (!level) return empty
    let result = empty
    for (const row of heroFavorRows(tables, heroId)) {
        if (row.favorabilityLevel > level) break
        if (row.levelUpAttribute) result = cumulative(row, result)
    }
    return result
}

const bonuses = new WeakMap()
function cumulative(row, prior) {
    const cached = bonuses.get(row)
    if (cached?.prior === prior && cached.source === row.levelUpAttribute) return cached.result
    const values = new Map(prior)
    for (const pair of row.levelUpAttribute.split('|')) {
        const [id, amount, ...extra] = pair.split('#').map(Number)
        const sum = (values.get(id) ?? 0) + amount
        ensure(
            !extra.length && Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(sum),
            'Invalid hero favor attribute',
            ErrorCode.GameConfig,
        )
        values.set(id, sum)
    }
    const result = Object.freeze([...values].map((pair) => Object.freeze(pair)))
    bonuses.set(row, { prior, source: row.levelUpAttribute, result })
    return result
}
