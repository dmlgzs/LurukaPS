import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// Current GrowUpAssistCharInner0602c3af checks the current run dictionary.
// Permanent80010 unlocks and archived endings are different sources.
function currentAssistants(g) {
    if (!g || !positive(g.cur_starting_id)) return []
    const rows = g.assist_chars ?? []
    ensure(
        Array.isArray(rows) &&
            rows.every((row) => positive(row?.assist_char_id)) &&
            new Set(rows.map((row) => row.assist_char_id)).size === rows.length,
        'Cultivation runtime assistants are damaged',
        ErrorCode.GameConfig,
    )
    return rows
}

export function hasGrowupAssistant(g, assistantId) {
    return currentAssistants(g).some((row) => row.assist_char_id === assistantId)
}

// Current GrowUpAssistNum0602c3c6 counts this same run dictionary. Unknown
// retired IDs may remain in storage, but are not current assistant definitions.
export function growupAssistantCount(g, definitions) {
    return currentAssistants(g).filter((row) => definitions.has(row.assist_char_id)).length
}
