// 9301 and 9302 come from the client by themselves: it locks live special kibo
// and eggs around the player, so that a timed refresh cannot replace them in
// sight. Locks belong to the connection and its current map. The client drops
// its own on a reconnect, map change or scene reset.
import policy from '../configs/world-refresh-lock-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { refreshRandomHabitats } from './world-random-habitats.js'
import { replaceHeldEgg } from './world-daily-collections.js'

export function resetRefreshLocks(c) {
    c.refreshLocks?.ids.clear()
    c.refreshLocks?.held.clear()
}

function lock(c, { map_id, obj_id }) {
    const { ids } = c.refreshLocks
    ensure(map_id === c.state.world.map_id && obj_id > 0, 'Lock is for another map', ErrorCode.InvalidArgument)
    ensure(ids.size < policy.maxLocks || ids.has(obj_id), 'Too many locked objects', ErrorCode.InvalidArgument)
    ids.add(obj_id)
    return {}
}

// Weekly rare kibo follow on the next tick, which polls their cycle anyway.
function unlock(c, { obj_id }) {
    const { ids, held } = c.refreshLocks,
        eggGroup = held.get(obj_id)
    ids.delete(obj_id)
    held.delete(obj_id)
    if (eggGroup) replaceHeldEgg(c, obj_id, eggGroup)
    else refreshRandomHabitats(c)
    return {}
}

export function registerRefreshLocks(on) {
    on('LockWorldObjReq', lock)
    on('UnLockWorldObjReq', unlock)
}

// Locks change all the time while travelling. Only an unlock that kept a
// refresh waiting needs the transaction; that one returns null.
export function replyRefreshLock(game, session, name, handler, request, reply) {
    const locks = (session.refreshLocks ??= { ids: new Set(), held: new Map() })
    if (name === 'CSProtoUnLockWorldObjReq') {
        if (locks.held.has(request.obj_id)) return null
        locks.ids.delete(request.obj_id)
        return [reply({})]
    }
    return game.store.read(session.id, (state) => [reply(handler({ state, refreshLocks: locks }, request))], {
        cacheKey: session,
    })
}
