import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'

const catalogues = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// GetOriginItemByChange selects by output. The three tickets all have
// the same input currency, so an input-only lookup cannot distinguish them.
export function exchangeOrigin(tables, type, id) {
    const definitions = tables.get('common_item_change')
    let byOutput = catalogues.get(definitions)
    if (!byOutput) {
        byOutput = new Map()
        for (const row of definitions) {
            const outputs = parseRewards(row.change)
            for (const output of outputs) {
                const key = output.itemtype + ':' + output.itemid
                byOutput.set(key, byOutput.has(key) || outputs.length !== 1 ? null : { row, output })
            }
        }
        catalogues.set(definitions, byOutput)
    }
    const recipe = byOutput.get(type + ':' + id)
    ensure(recipe, 'Exchange origin is missing or ambiguous', ErrorCode.GameConfig)
    ensure(positive(recipe.row.itemId) && positive(recipe.row.itemNum), 'Invalid exchange cost', ErrorCode.GameConfig)
    ensure(recipe.row.itemType === 10, 'Exchange currency source is unsupported', ErrorCode.FunctionClosed)
    return recipe
}
