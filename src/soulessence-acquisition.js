import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const drafts = new WeakSet(),
    positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
const uint64 = (value) =>
    ((typeof value === 'string' && /^\d+$/.test(value)) || (Number.isSafeInteger(value) && value >= 0)) &&
    BigInt(value) <= 0xffffffffffffffffn
const ownedIds = (state) => (state.player.soulessence_infos.soulessences ?? []).map((item) => item.id).filter(positive)

export function initializeSoulessenceAcquisition(state) {
    state.soulessenceAcquisition = { version: 1, complete: true, seen: [...new Set(ownedIds(state))] }
}

export function retainSoulessenceAcquisitions(state) {
    if (drafts.has(state)) return state.soulessenceAcquisition
    const old = state.soulessenceAcquisition
    ensure(
        old === undefined ||
            (old &&
                old.version === 1 &&
                typeof old.complete === 'boolean' &&
                Array.isArray(old.seen) &&
                old.seen.every(positive) &&
                new Set(old.seen).size === old.seen.length),
        'Invalid saved soul acquisition knowledge',
        ErrorCode.GameConfig,
    )
    const seen = new Set([...(old?.seen ?? []), ...ownedIds(state)])
    if (!old) {
        // Only a retained successful draw's well-formed item is positive
        // evidence. Its absence cannot prove never-owned in a legacy save.
        const history = state.gacha?.history
        for (const row of Array.isArray(history) ? history : [])
            if (
                row &&
                uint64(row.record_id) &&
                BigInt(row.record_id) > 0n &&
                uint64(row.gacha_time) &&
                positive(row.pool_id) &&
                Array.isArray(row.item) &&
                row.item.length > 0 &&
                row.item.every((item) => item && [item.item_type, item.item_id, item.item_num].every(positive))
            )
                for (const item of row.item)
                    if (item?.item_type === 9 && positive(item.item_id) && positive(item.item_num))
                        seen.add(item.item_id)
    }
    // Fork the small sidecar before any write; failed inventory drafts must
    // not leak a newly-seen definition into a previously accepted state.
    state.soulessenceAcquisition = { version: 1, complete: old?.complete ?? false, seen: [...seen] }
    drafts.add(state)
    return state.soulessenceAcquisition
}

export function firstSoulessenceAcquisition(state, id) {
    const knowledge = retainSoulessenceAcquisitions(state)
    if (knowledge.seen.includes(id)) return false
    if (knowledge.complete) return true
    console.warn('[soulessence-acquisition]', JSON.stringify({ event: 'unknown-first-get', itemId: id }))
    return undefined
}

export function recordSoulessenceAcquisition(state, id) {
    const knowledge = retainSoulessenceAcquisitions(state)
    if (!knowledge.seen.includes(id)) knowledge.seen.push(id)
}
