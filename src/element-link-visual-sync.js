import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { u64 } from './combat-state.js'

const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
function position(value) {
    ensure(object(value), 'Invalid element link position', ErrorCode.InvalidArgument)
    ensure(
        Object.entries(value).every(
            ([key, n]) =>
                ['x', 'y', 'z'].includes(key) && Number.isSafeInteger(n) && n >= -0x80000000 && n <= 0x7fffffff,
        ),
        'Invalid element link position',
        ErrorCode.InvalidArgument,
    )
    return { ...value }
}
function data(value) {
    ensure(object(value), 'Missing element link node data', ErrorCode.InvalidArgument)
    ensure((value.type ?? 0) === 0, 'Element link node model is not implemented', ErrorCode.FunctionClosed)
    const target = u64(value.target_uid)
    ensure(target !== '0', 'Element link target is missing', ErrorCode.InvalidTarget)
    return {
        ...(value.type === undefined ? {} : { type: value.type }),
        target_uid: target,
        ...(value.pos === undefined ? {} : { pos: position(value.pos) }),
    }
}
function currentBattle(c) {
    const battle = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat : null
    ensure(battle, 'Element link is outside the current battle', ErrorCode.InvalidTarget)
    return battle
}
function element(c, elemUid, owner) {
    const battle = currentBattle(c),
        record = battle.elements?.[elemUid]
    ensure(record, 'Element link belongs to an unknown element', ErrorCode.InvalidTarget)
    ensure(
        record.tar_id === owner || record.buff?.creator_id === owner,
        'Element link owner does not match the element',
        ErrorCode.InvalidTarget,
    )
    return { battle, record }
}
function ownerOf(c, value) {
    const owner = u64(value)
    ensure(owner !== '0', 'Ownerless element link is not implemented', ErrorCode.FunctionClosed)
    return owner
}
function broadcast(c, name, value) {
    c.broadcast({ kind: 'map', map: c.state.world.map_id, sender: c.id }, name, value)
}

// 11152/11153, 11154/11155, 11156/11157 mirror the bullet link relay: the
// client's element chain is visual only, so validate the sender's element
// ownership, keep a bounded node cache on the element record and relay the
// paired SC message. No damage, buff layer or admission is derived from it.
export function syncElementLinkAdd(c, request) {
    const owner = ownerOf(c, request.uid),
        elemUid = u64(request.elem_uid)
    ensure(elemUid !== '0', 'Missing element identity', ErrorCode.InvalidArgument)
    ensure(
        object(request.node) && positive(request.node.node_id),
        'Invalid element link node',
        ErrorCode.InvalidArgument,
    )
    const node = { node_id: request.node.node_id, data: data(request.node.data) },
        { record } = element(c, elemUid, owner)
    record.link_nodes ??= {}
    record.link_nodes[node.node_id] = node
    const keys = Object.keys(record.link_nodes)
    if (keys.length > 64) delete record.link_nodes[keys[0]]
    broadcast(c, 'SCProtoAddElementBattleLinkNodeSync', { uid: owner, elem_uid: elemUid, node })
}
export function syncElementLinkDelete(c, request) {
    const owner = ownerOf(c, request.uid),
        elemUid = u64(request.elem_uid)
    ensure(positive(request.node_id), 'Invalid element link node', ErrorCode.InvalidArgument)
    const { record } = element(c, elemUid, owner)
    if (record.link_nodes) delete record.link_nodes[request.node_id]
    broadcast(c, 'SCProtoDelElementBattleLinkNodeSync', {
        uid: owner,
        elem_uid: elemUid,
        node_id: request.node_id,
    })
}
export function syncElementLinkUpdate(c, request) {
    const owner = ownerOf(c, request.uid),
        elemUid = u64(request.elem_uid)
    ensure(positive(request.node_id), 'Invalid element link node', ErrorCode.InvalidArgument)
    const value = data(request.data),
        { record } = element(c, elemUid, owner)
    ensure(record.link_nodes?.[request.node_id], 'Element link node does not exist', ErrorCode.InvalidTarget)
    record.link_nodes[request.node_id] = { node_id: request.node_id, data: value }
    broadcast(c, 'SCProtoUpdateElementBattleLinkNodeSync', {
        uid: owner,
        elem_uid: elemUid,
        node_id: request.node_id,
        data: value,
    })
}
