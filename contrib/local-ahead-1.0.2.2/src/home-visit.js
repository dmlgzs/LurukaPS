import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// CSEnterHome.creator_id is the requested home owner (0/absent = local player).
// Client 1.0.2.2 has no reachable other-home entry: the only sender is
// homeAction.req_enterHome, its only caller passes no creator, and the
// friend-list "visitHome" entry only shows a message. Refuse non-self ids
// explicitly instead of entering the local home under another owner's id.
export function enterHomeTarget(value, self) {
    // Optional proto field: absent (undefined/null) is the same as 0 = local.
    value ??= 0
    ensure(
        Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
        'Invalid home creator id',
        ErrorCode.InvalidArgument,
    )
    ensure(
        Number.isSafeInteger(self) && self > 0 && self <= 0xffffffff,
        'Invalid local player id',
        ErrorCode.GameConfig,
    )
    ensure(!value || value === self, 'Visiting other homes is not implemented', ErrorCode.FunctionClosed)
    return value || self
}
