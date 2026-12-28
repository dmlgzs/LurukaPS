import protobuf from 'protobufjs'

// Two packets hold most of a login: every actor's attributes and every pet.
// Their SENT signatures used to be decoded back from the bytes just written.
// Keep each row as those bytes, and decode it only if it must be compared with
// a different one or sent again.
const lists = {
    CSProtoHeroAttrInfoSync: { path: ['heros'], key: 'hero_guid' },
    CSProtoPetInfoSync: { path: ['pet_infos', 'pets'], key: 'guid' },
}
export class SentRow {
    #text
    constructor(protocol, type, bytes) {
        Object.defineProperty(this, 'protocol', { value: protocol })
        this.type = type
        this.bytes = bytes
    }
    get value() {
        return this.protocol.decode(this.type, this.bytes)
    }
    get text() {
        return (this.#text ??= JSON.stringify(this.value))
    }
}
const text = (signature) => (signature instanceof SentRow ? signature.text : signature)
export function sameSignature(a, b) {
    if (a === b) return true
    if (a === undefined || b === undefined) return false
    if (a instanceof SentRow && b instanceof SentRow && a.type === b.type && a.bytes.equals(b.bytes)) return true
    return text(a) === text(b)
}

// Split one level of a message into the entries of a repeated field and the
// remaining bytes. Null for anything but ordinary length-delimited entries.
function split(bytes, id) {
    const reader = protobuf.Reader.create(bytes),
        found = [],
        rest = []
    while (reader.pos < reader.len) {
        const start = reader.pos,
            tag = reader.uint32()
        if (tag >>> 3 === id) {
            if ((tag & 7) !== 2) return null
            const size = reader.uint32()
            if (reader.pos + size > reader.len) return null
            found.push(bytes.subarray(reader.pos, reader.pos + size))
            reader.pos += size
        } else {
            reader.skipType(tag & 7)
            rest.push(bytes.subarray(start, reader.pos))
        }
    }
    return { found, rest: Buffer.concat(rest) }
}
function rowKey(bytes, field) {
    const reader = protobuf.Reader.create(bytes)
    let key
    while (reader.pos < reader.len) {
        const tag = reader.uint32()
        if (tag >>> 3 === field.id) key = String(reader.uint64())
        else reader.skipType(tag & 7)
    }
    return key
}
// The decoded packet with its long list left as bytes, or null to decode it.
export function decodeWithRows(protocol, name, bytes) {
    const list = lists[name]
    if (!list || bytes.length < 2048) return null
    const levels = []
    let type = protocol.type(protocol.byName.get(name).rsp),
        part = bytes
    for (const field of list.path) {
        const { id, repeated, resolvedType } = type.fields[field] ?? {},
            pieces = id && split(part, id)
        if (!pieces || (!repeated && pieces.found.length !== 1)) return null
        levels.push(protocol.decode(type.fullName.slice(1), pieces.rest))
        type = resolvedType
        if (repeated) {
            const key = type.fields[list.key]
            if (key?.type !== 'uint64') return null
            const row = type.fullName.slice(1)
            levels.push(
                pieces.found.map((slice) => {
                    const sent = new SentRow(protocol, row, slice)
                    sent[list.key] = rowKey(slice, key)
                    return sent
                }),
            )
        } else part = pieces.found[0]
    }
    for (let i = list.path.length - 1; i >= 0; i--) levels[i][list.path[i]] = levels[i + 1]
    return levels[0]
}
