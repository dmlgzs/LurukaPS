import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogues = new WeakMap(),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

export function validateSharedBattleAttributes(rows, code = ErrorCode.GameConfig) {
    ensure(Array.isArray(rows) && rows.length <= 256, 'Malformed shared property snapshot', code)
    for (const row of rows) {
        const values = row?.attr_values === undefined ? [] : row.attr_values
        ensure(
            uint(row?.attrId) && row.attrId > 0 && Array.isArray(values) && values.length <= 256,
            'Malformed shared property block',
            code,
        )
        for (const entry of values)
            ensure(
                entry &&
                    typeof entry === 'object' &&
                    !Array.isArray(entry) &&
                    (entry.attr_type === undefined || (uint(entry.attr_type) && entry.attr_type <= 6)) &&
                    (entry.attr_tag === undefined || uint(entry.attr_tag)) &&
                    (entry.value === undefined || Number.isFinite(entry.value)),
                'Malformed shared property component',
                code,
            )
    }
}

// Current SyncBattleProperty0602873d/0602872f: fields0/1/2/6 are
// singleton components;dynamic3/4/5 have independent attrTag slots.
// Reports set absolute component values,not arithmetic deltas.
export function mergeSharedBattleAttributes(tables, previous, updates) {
    validateSharedBattleAttributes(previous ?? [])
    validateSharedBattleAttributes(updates, ErrorCode.InvalidArgument)
    let known = catalogues.get(tables)
    if (!known) {
        known = { ids: new Set(tables.get('battle_info').map((row) => row.attrVal)), warned: new Set() }
        catalogues.set(tables, known)
    }
    const blocks = new Map()
    for (const row of [...(previous ?? []), ...updates]) {
        // Current SetPropertyId0600b1b2 keeps default ratio1 when the display
        // table has no row. A wire cache must not invent a stricter admission
        // gate or perform a guessed ratio conversion. Bound diagnostics only.
        if (!known.ids.has(row.attrId) && !known.warned.has(row.attrId) && known.warned.size < 32) {
            known.warned.add(row.attrId)
            console.warn(
                '[shared-property]',
                JSON.stringify({ event: 'unlisted-battle-property', attr_id: row.attrId }),
            )
        }
        if (!blocks.has(row.attrId)) blocks.set(row.attrId, new Map())
        const values = blocks.get(row.attrId)
        for (const entry of row.attr_values ?? []) {
            const type = entry.attr_type ?? 0,
                tag = type >= 3 && type <= 5 ? (entry.attr_tag ?? 0) : 0
            values.set(`${type}:${tag}`, { attr_type: type, attr_tag: tag, value: entry.value ?? 0 })
        }
        ensure(values.size <= 256, 'Shared property component capacity exceeded', ErrorCode.FunctionClosed)
    }
    ensure(blocks.size <= 256, 'Shared property snapshot capacity exceeded', ErrorCode.FunctionClosed)
    return [...blocks].map(([attrId, values]) => ({ attrId, attr_values: [...values.values()] }))
}
