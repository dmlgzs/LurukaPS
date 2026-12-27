import { createHash } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// The current station UI sends the same pet GUID to assign and withdraw.
// Keep each protocol's retry window independent, including across a later swap.
export function workReceipt(c, request, field) {
    if (!c.requestKey) return { repeated: false, commit() {} }
    const hash = (value) => createHash('sha256').update(value).digest('hex')
    const key = hash(c.requestKey),
        payload = hash(JSON.stringify(request)),
        rows = c.state[field] ?? []
    ensure(
        Array.isArray(rows) &&
            rows.every((row) => /^[a-f0-9]{64}$/.test(row?.key) && /^[a-f0-9]{64}$/.test(row?.payload)),
        'Invalid station work request receipts',
        ErrorCode.GameConfig,
    )
    const previous = rows.find((row) => row.key === key)
    ensure(
        !previous || previous.payload === payload,
        'Station work sequence reused with different payload',
        ErrorCode.InvalidPacket,
    )
    return {
        repeated: !!previous,
        commit() {
            c.state[field] = [...rows, { key, payload }].slice(-256)
        },
    }
}
