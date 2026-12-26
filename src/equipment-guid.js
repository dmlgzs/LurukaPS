import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// grantRewards only appends to each bag, updating its saved cursor after
// every grant. Reconcile a missing or stale cursor once per bag per call.
// Never retain this check across transactions, restores or failed requests.
export function equipmentGuidStart(bag, saved, count, checked) {
    let next = Math.max(1, saved ?? 1)
    if (!checked?.has(bag)) {
        for (const row of bag) next = Math.max(next, Number(row.guid) + 1)
        checked?.add(bag)
    }
    ensure(
        Number.isSafeInteger(next) && next + count - 1 <= 0xffffffff,
        'Equipment identity space exhausted',
        ErrorCode.GameConfig,
    )
    return next
}
