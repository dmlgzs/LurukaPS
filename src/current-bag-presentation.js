import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogues = new WeakMap(),
    notices = new WeakMap(),
    positive = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff

function catalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const rows = tables.get('common_item')
    ensure(
        Array.isArray(rows) &&
            rows.length > 0 &&
            rows.every((row) => row && positive(row.id)) &&
            new Set(rows.map((row) => row.id)).size === rows.length,
        'Current common-item presentation catalogue is malformed',
        ErrorCode.GameConfig,
    )
    const ids = new Set(rows.map((row) => row.id))
    catalogues.set(tables, ids)
    return ids
}

function diagnose(tables, ids) {
    const unique = [...new Set(ids)].sort((a, b) => a - b),
        key = unique.join(',')
    let seen = notices.get(tables)
    if (!seen) notices.set(tables, (seen = new Set()))
    if (seen.has(key)) return
    seen.add(key)
    if (seen.size > 128) seen.delete(seen.values().next().value)
    try {
        console.warn(
            '[bag-presentation] ' +
                JSON.stringify({ ids: unique.slice(0, 16), count: unique.length, action: 'omit-wire-preserve-assets' }),
        )
    } catch {
        // Diagnostics must not change the item or delivery transaction.
    }
}

export function projectCurrentBag(tables, player, protocol) {
    const bag = player?.sbag_infos
    if (!Array.isArray(bag?.items) || !bag.items.length) return player
    const ids = catalogue(tables),
        hidden = [],
        items = bag.items.filter((item) => {
            const id = Number(item?.itemid),
                type = Number(item?.itemtype ?? 3)
            // Preserve other resource classes and zero-count/GUID-only deletion deltas.
            // Their identity/structure still belongs to the existing codec.
            if (![0, 3].includes(type) || Number(item?.itemnum ?? 0) === 0 || !positive(id) || ids.has(id)) return true
            const schema = protocol.type('cs.CommonItem')
            // Omission must not hide unknown fields or a malformed wire value.
            // This is the same validation as encode(), without allocating bytes.
            protocol.checkFields(schema, item)
            const error = schema.verify(schema.fromObject(item))
            if (error) throw Error(`cs.CommonItem: ${error}`)
            hidden.push(id)
            return false
        })
    if (!hidden.length) return player
    diagnose(tables, hidden)
    return { ...player, sbag_infos: { ...bag, items } }
}
