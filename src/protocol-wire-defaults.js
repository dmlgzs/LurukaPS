// The current pooled ActFollow constructor/Reset leave claimedTypes null.
// Its UI calls Enumerable.Contains without a null guard. An explicit empty
// packed segment initializes protobuf-net's list without inventing a claim.
export function installProtocolWireDefaults(root, prepared) {
    const type = root.lookup('cs.ActFollow'),
        field = type?.fields?.claimed_types
    if (!type) return
    if (!field?.repeated || field.map || field.type !== 'uint32') {
        console.warn('[protocol-wire-defaults] ActFollow.claimed_types shape changed; empty-list override disabled')
        return
    }
    if (!prepared.has(type)) {
        type.setup()
        prepared.add(type)
    }
    const encode = type.encode,
        tag = field.id * 8 + 2
    type.encode = function encodeFollowWithEmptyTypes(message, writer) {
        const output = encode.call(this, message, writer)
        if (!message.claimed_types?.length) output.uint32(tag).uint32(0)
        return output
    }
    return type
}
