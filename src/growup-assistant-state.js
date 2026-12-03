import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// Current GrowUpAssistCharInner0602c3af checks the current run dictionary.
// Permanent80010 unlocks and archived endings are different sources.
export function hasGrowupAssistant(g, assistantId) {
    if (!g || !positive(g.cur_starting_id)) return false
    const rows = g.assist_chars ?? []
    ensure(
        Array.isArray(rows) &&
            rows.every((row) => positive(row?.assist_char_id)) &&
            new Set(rows.map((row) => row.assist_char_id)).size === rows.length,
        'Cultivation runtime assistants are damaged',
        ErrorCode.GameConfig,
    )
    return rows.some((row) => row.assist_char_id === assistantId)
}
