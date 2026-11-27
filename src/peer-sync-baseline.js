import { prepareSentPeerCache } from './sync-delta.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Routing/admission and current socket ownership must already be authorized.
// A socket.write(false) still accepts bytes into Node's queue;only a throw
// means that enqueue failed. This is SENT state,not a receipt from the client.
export function enqueuePeerSync(protocol, session, packet, enqueue) {
    ensure(
        Number.isSafeInteger(session?.id) && session.id > 0,
        'Peer sync recipient is unavailable',
        ErrorCode.GameConfig,
    )
    ensure(
        !packet.recipient || packet.recipient === session.id,
        'Peer sync packet recipient changed',
        ErrorCode.GameConfig,
    )
    ensure(
        session.syncCache === undefined || session.syncCache instanceof Map,
        'Malformed peer sync baseline',
        ErrorCode.GameConfig,
    )
    const commit = prepareSentPeerCache(protocol, session, packet),
        result = enqueue()
    commit?.()
    return result
}
