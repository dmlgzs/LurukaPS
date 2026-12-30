import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { optionalRows } from './table-optional.js'

// MassKibo requests 9183 UseItem / 9184 UsedPosReq / 9185 UsedPosRes.
//
// Evidence (client 1.0.2.2):
//  · kibo_area, kibo_area_generator, kibo_area_prob, kibo_area_rule and
//    game_events_kiboarea carry full column definitions but zero rows in both
//    the original export and the server Tables copy, while the client keeps
//    ReqMassKiboUseItem and the MassKiboConf* error family.
//  · 9184 is server-to-client: the client exposes only
//    OnReceiveMassKiboUsedPosReq (no sender), its name is SCProto*, and the
//    client answers with 9185 MassKiboUsedPosRes. The server owns the request,
//    so a client-sent copy is a protocol violation.
//  · 9185 is the client's answer to that server request; it is only valid
//    while a request is pending.
const MAX_POSITIONS = 512

function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}
function positions(value) {
    const list = value ?? []
    ensure(Array.isArray(list) && list.length <= MAX_POSITIONS, 'Too many MassKibo positions')
    ensure(
        list.every((pos) => Number.isInteger(pos) && pos > 0 && pos <= 0xffffffff),
        'Invalid MassKibo position',
    )
    ensure(new Set(list).size === list.length, 'Duplicate MassKibo position')
    return list
}
function areaConfiguration(tables) {
    const areas = optionalRows(tables, 'kibo_area')
    ensure(areas.length > 0, 'MassKibo area configuration unavailable', ErrorCode.MassKiboConfNoArea)
    return areas
}

export function registerMassKibo(on) {
    on('MassKiboUseItem', (c, r) => {
        const item = uint(r.item_id, 'MassKibo item')
        ensure(item > 0, 'Invalid MassKibo item')
        ensure(c.tables.find('common_item', item), 'Unknown MassKibo item', ErrorCode.InvalidArgument)
        positions(r.used_pos_list)
        areaConfiguration(c.tables)
    })
    on('SCProtoMassKiboUsedPosReq', () => {
        // Server-to-client request: a client must never send it.
        ensure(false, 'SCProtoMassKiboUsedPosReq is server to client', ErrorCode.InvalidProtoID)
    })
    on('MassKiboUsedPosRes', (c, r) => {
        const key = uint(r.req_key, 'MassKibo request key')
        ensure(key > 0, 'Invalid MassKibo request key')
        positions(r.used_pos_list)
        const pending = c.state.massKiboPending
        ensure(pending && pending.req_key === key, 'No pending MassKibo position request', ErrorCode.InvalidReq)
        delete c.state.massKiboPending
    })
}
