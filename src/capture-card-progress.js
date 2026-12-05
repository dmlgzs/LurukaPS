import { parsePetGuid } from './pet-guid.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff,
    identity = (v) => typeof v === 'string' && /^[1-9][0-9]*$/.test(v) && BigInt(v) <= 0xffffffffffffffffn,
    warned = new Set()

function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[capture-card-progress] ' + JSON.stringify({ reason, action: 'preserve-unproven-capture' }))
    } catch {
        // Optional history does not change the catch or its rewards.
    }
}

export function captureCardProgressRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 4 || tokens[0] !== 15084 || !tokens.every(positive)) return false
    const condition = tables.find('common_condition', tokens[0]),
        item = tables.find('common_item', tokens[1])
    return (
        condition?.name === 'CatchKiboWithCard' &&
        condition.type === 0 &&
        item?.type === 410 &&
        tables.get('pet_catchitem').filter((row) => row.type === item.subId).length === 1 &&
        !!tables.find('pet', tokens[2])
    )
}

export function captureCardProgressValue(tables, state, tokens, facts = new Map()) {
    if (!captureCardProgressRule(tables, tokens)) return null
    const key = 'committed-capture-card-and-species'
    if (!facts.has(key)) {
        const receipts = state.petCaptureResults,
            owner = state.player?.basic_info?.id,
            captures = new Map(),
            conflicts = new Set()
        if (receipts !== undefined && (!object(receipts) || !positive(owner))) {
            diagnose('unreadable-capture-history')
            facts.set(key, null)
            return null
        }
        for (const [id, row] of Object.entries(receipts ?? {})) {
            try {
                const actor = id.startsWith('history:') ? id.slice(8) : id,
                    namespace =
                        identity(actor) && (id.startsWith('history:') || [3n, 4n, 7n].includes(BigInt(actor) >> 56n)),
                    parsed = parsePetGuid(row?.guid)
                if (
                    !namespace ||
                    !object(row) ||
                    !identity(row.guid) ||
                    parsed.guid !== row.guid ||
                    parsed.type !== 2 ||
                    parsed.index === 0 ||
                    parsed.ownerId !== owner ||
                    !positive(row.item_id) ||
                    !positive(row.pet_id) ||
                    !positive(row.map_id) ||
                    !positive(row.time)
                ) {
                    diagnose('unverifiable-capture-receipt')
                    if (identity(row?.guid)) conflicts.add(row.guid)
                    continue
                }
                const summary = JSON.stringify([row.item_id, row.pet_id, row.map_id, row.time]),
                    previous = captures.get(row.guid)
                if (previous && previous.summary !== summary) {
                    conflicts.add(row.guid)
                    diagnose('conflicting-capture-receipts')
                } else captures.set(row.guid, { summary, item: row.item_id, pet: row.pet_id })
            } catch {
                diagnose('unverifiable-capture-receipt')
                if (identity(row?.guid)) conflicts.add(row.guid)
            }
        }
        for (const id of conflicts) captures.delete(id)
        facts.set(key, captures)
    }
    const captures = facts.get(key)
    if (!captures) return null
    return [...captures.values()].filter((row) => row.item === tokens[1] && row.pet === tokens[2]).length
}
