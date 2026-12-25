import { EncodedMessage } from './protocol-encoder.js'

// Two messages list every pet of a player, although hardly any of them changed
// since the last one. Keep the bytes a pet was written as, for as long as its
// row stays the accepted, sealed one. Only bytes are kept: the attribute
// objects of all pets would take several times the memory.
const caches = new WeakMap()
const lists = {
    CSProtoHeroAttrInfoSync: ['heros'],
    CSProtoPetInfoSync: ['pet_infos', 'pets'],
}

// `key` stands for everything but the row itself that `build` depends on. Undefined
// when the row can still change or does not have a canonical encoding.
export function sharedRow(protocol, name, row, key, build, fields) {
    if (!protocol?.rowType || !Object.isFrozen(row)) return
    let types = caches.get(protocol)
    if (!types) caches.set(protocol, (types = new Map()))
    let rows = types.get(name)
    if (!rows) types.set(name, (rows = { type: protocol.rowType(name, lists[name]), known: new WeakMap() }))
    const known = rows.known.get(row)
    if (known?.key === key) return known.message
    const bytes = protocol.encodeRow(rows.type, build())
    if (!bytes) return
    const message = Object.freeze(Object.assign(new EncodedMessage(rows.type, bytes), fields))
    rows.known.set(row, { key, message })
    return message
}
