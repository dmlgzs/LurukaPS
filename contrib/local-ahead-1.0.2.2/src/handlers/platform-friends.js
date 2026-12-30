import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// 5025 PlatformFriendQuery: batch reverse lookup of platform account ids.
//
// The server has no platform SDK; the only local identity it knows is the
// account open_id used at login (accounts.open_id UNIQUE). The handler resolves
// each requested id by exact string equality and returns only ids that exist
// locally; unknown platform ids are skipped rather than guessed. Page is echoed
// unchanged. source selects a platform list on the client and has no server
// meaning here, so it is validated as a plain uint32.
const MAX_ACCOUNTS = 100

export function registerPlatformFriends(on, store) {
    on('PlatformFriendQuery', (c, r) => {
        const ids = r.platform_account_ids ?? []
        ensure(Array.isArray(ids) && ids.length <= MAX_ACCOUNTS, 'Too many platform account ids')
        ensure(
            ids.every(
                (id) => typeof id === 'string' && id.length > 0 && Buffer.byteLength(id) <= 128 && !id.includes('\0'),
            ),
            'Invalid platform account id',
        )
        ensure(new Set(ids).size === ids.length, 'Duplicate platform account id')
        const page = r.page ?? 0,
            source = r.source ?? 0
        ensure(Number.isInteger(page) && page >= 0 && page <= 0xffffffff, 'Invalid platform friend page')
        ensure(Number.isInteger(source) && source >= 0 && source <= 0xffffffff, 'Invalid platform friend source')
        const friends = []
        for (const account of ids) {
            const pid = store.playerIdByOpenId(account)
            if (pid) friends.push({ platform_account_id: account, pid })
        }
        return { friends, page }
    })
}
