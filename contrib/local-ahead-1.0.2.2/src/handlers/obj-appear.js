import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { u64 } from '../combat-state.js'

// 11078 ObjAppearReq: the client asks for actor appearance data by opaque
// agent uid and expects SCBatchObjAppear.
//
// World-object AOI identities are one-way: world-object-aoi.js builds an agent
// uid from the current source but never maps one back to a descriptor, and the
// appear payload needs obj_id/obj_type/obj_index plus a BattleEntitySyncInfo
// projection that the server has no model for. Affirming a partial actor would
// hand the client an unusable entity. The handler validates the uid list and
// refuses; live AOI creation keeps using its own native request path.
const MAX_AGENTS = 256

export function registerObjAppear(on) {
    on('ObjAppearReq', (c, r) => {
        const list = r.agent_uids ?? []
        ensure(Array.isArray(list) && list.length > 0 && list.length <= MAX_AGENTS, 'Invalid agent uid list')
        const ids = list.map(u64)
        ensure(new Set(ids).size === ids.length, 'Duplicate agent uid')
        ensure(false, 'ObjAppear agent resolution is not implemented', ErrorCode.FunctionClosed)
    })
}
