import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'
import { ornamentBaseRows, ornamentLevels, ornamentValueTables } from './ornament-values.js'

const levels = new WeakMap()
export function nextOrnamentLevel(external, item) {
    const tables = ornamentValueTables(external),
        config = tables.find('accessory', item.id)
    ensure(config, 'Ornament configuration unavailable', ErrorCode.OrnamentConfFail)
    ensure(Number.isSafeInteger(item.lv) && item.lv >= 0, 'Invalid saved ornament level', ErrorCode.GameConfig)
    if (!levels.has(tables)) levels.set(tables, new Map())
    const byItem = levels.get(tables)
    if (!byItem.has(item.id)) {
        const entries = new Map()
        for (const rows of ornamentLevels(tables, item.id)?.values() ?? []) {
            const [row] = rows
            ensure(
                Number.isSafeInteger(row.level) && row.level >= 0,
                'Invalid ornament level configuration',
                ErrorCode.AccessoryLevelUpConfFail,
            )
            for (let i = 1; i < rows.length; i++) {
                const first = rows[i]
                ensure(
                    [
                        'accessoryId',
                        'rarity',
                        'level',
                        'slot',
                        'item',
                        'return_item',
                        'unlock_entry',
                        'smelt_point',
                    ].every((key) => JSON.stringify(first[key]) === JSON.stringify(row[key])),
                    'Conflicting ornament level configuration',
                    ErrorCode.AccessoryLevelUpConfFail,
                )
            }
            entries.set(row.level, row)
        }
        byItem.set(item.id, entries)
    }
    const entries = levels.get(tables).get(item.id)
    ensure(entries?.size, 'Ornament level configuration unavailable', ErrorCode.AccessoryLevelUpConfFail)
    const current = entries.get(item.lv),
        maximum = Math.max(...entries.keys())
    ensure(current && item.lv <= maximum, 'Saved ornament level not configured', ErrorCode.AccessoryLevelUpConfFail)
    ensure(item.lv < maximum, 'Ornament is at maximum level', ErrorCode.OrnamentMaxLv)
    const next = entries.get(item.lv + 1)
    ensure(
        next && current.rarity === config.rarity && next.rarity === config.rarity,
        'Ornament next level unavailable',
        ErrorCode.AccessoryLevelUpConfFail,
    )
    ornamentBaseRows(tables, config, next.level)
    const costs = parseRewards(current.item)
    ensure(
        costs.every((cost) => [3, 10].includes(cost.itemtype)),
        'Ornament upgrade cost category not implemented',
        ErrorCode.FunctionClosed,
    )
    return { level: next.level, costs }
}
