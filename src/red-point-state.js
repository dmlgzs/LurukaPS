import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
function flags(state) {
    const rows = state.flags ?? {}
    ensure(object(rows), 'Saved player flags are malformed', ErrorCode.GameConfig)
    return rows
}
function payload(rows) {
    const group = (flag) => {
        const ids = new Map()
        for (const row of rows)
            if (row.flag === flag) {
                if (!ids.has(row.id)) ids.set(row.id, [])
                ids.get(row.id).push(row.sub)
            }
        return [...ids].sort((a, b) => a[0] - b[0]).map(([id, sub]) => ({ id, sub_id: sub.sort((a, b) => a - b) }))
    }
    // Current RedDotStore.RspSyncData is additive: redpoints inserts true;
    // dredpoints removes. An empty list does not clear the whole client cache.
    return { infos: { redpoints: group(true), dredpoints: group(false) } }
}
export function redPointSnapshot(state) {
    const rows = []
    let ignored = 0
    for (const [key, flag] of Object.entries(flags(state))) {
        if (!key.startsWith('red:')) continue
        const match = /^red:([1-9][0-9]*):(0|[1-9][0-9]*)$/.exec(key)
        const id = Number(match?.[1]),
            sub = Number(match?.[2])
        if (!match || !uint(id) || !uint(sub) || typeof flag !== 'boolean') {
            ignored++
            continue
        }
        rows.push({ id, sub, flag })
    }
    if (ignored)
        try {
            console.warn(
                '[redpoint]',
                JSON.stringify({
                    event: 'invalid-saved-ui-flags',
                    accountId: state.player?.basic_info?.id ?? 0,
                    ignored,
                    action: 'preserve-storage-omit-invalid-wire-rows',
                }),
            )
        } catch {
            /* Diagnostics must not suppress valid UI flags or login. */
        }
    return payload(rows)
}
export function setRedPoint(c, request) {
    const id = request.id,
        sub = request.sub_id ?? 0,
        flag = request.flag ?? false
    ensure(
        uint(id) && id > 0 && uint(sub) && typeof flag === 'boolean',
        'Invalid red point state',
        ErrorCode.InvalidArgument,
    )
    // Preserve the original opaque UI identity and boolean; e.g. AreaNew uses
    // true as a seen marker, while an attendance caller sends false to clear.
    c.state.flags = { ...flags(c.state), [`red:${id}:${sub}`]: flag }
    c.pushBefore('CSProtoRedPointSync', payload([{ id, sub, flag }]))
    return {}
}
