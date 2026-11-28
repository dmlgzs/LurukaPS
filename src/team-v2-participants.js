import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Entry membership fixes identity,scaling and receipts. Scene participation
// can end independently without deleting that historical admission roster.
export function activeSharedMembers(run) {
    return run.members.filter((member) => !Object.hasOwn(run.departures ?? {}, member.id))
}
export function sharedConnectionHash(member) {
    return member?.connection_hashes?.at(-1) ?? member?.admission_connection_hash
}
export function knownSharedConnection(member, value) {
    return (
        !!member && (value === member.admission_connection_hash || member.connection_hashes?.includes(value) === true)
    )
}
export function validateSharedConnections(member) {
    const hashes = member.connection_hashes
    // LOCAL resource bound,not an official reconnect limit.
    ensure(
        hashes === undefined ||
            (Array.isArray(hashes) &&
                hashes.length > 0 &&
                hashes.length <= 1024 &&
                hashes[0] === member.admission_connection_hash &&
                new Set(hashes).size === hashes.length &&
                hashes.every((hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash))),
        'Shared connection history is malformed',
        ErrorCode.GameConfig,
    )
}
export function validateSharedDepartures(run) {
    const rows = run.departures
    ensure(
        rows === undefined || (rows && typeof rows === 'object' && !Array.isArray(rows)),
        'Malformed shared departure collection',
        ErrorCode.GameConfig,
    )
    for (const [id, row] of Object.entries(rows ?? {})) {
        const member = run.members.find((entry) => String(entry.id) === id)
        ensure(
            member &&
                row &&
                row.reason === 'quit' &&
                Number.isSafeInteger(row.at) &&
                row.at >= run.created_at &&
                Number.isSafeInteger(row.entry_instance_id) &&
                row.entry_instance_id > 0 &&
                Array.isArray(row.actor_ids) &&
                row.actor_ids.length <= 16 &&
                new Set(row.actor_ids).size === row.actor_ids.length &&
                row.actor_ids.every(
                    (id) => typeof id === 'string' && /^[1-9]\d*$/.test(id) && BigInt(id) < 1n << 64n,
                ) &&
                row.connection_hash === member.admission_connection_hash,
            'Shared departure is detached from its entry',
            ErrorCode.GameConfig,
        )
    }
    ensure(
        !rows || activeSharedMembers(run).length > 0 || run.phase === 'closed',
        'Empty shared scene has not been closed',
        ErrorCode.GameConfig,
    )
}
