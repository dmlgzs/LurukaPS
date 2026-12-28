// Identities arrive as decimal text and the same few hundred are taken apart
// again by every roster check. The number a text stands for never changes.
const known = new Map()
export function uint64Text(text) {
    let value = known.get(text)
    if (value === undefined) {
        value = BigInt(text)
        // Only a bound on memory; what is dropped is simply parsed again.
        if (known.size >= 8192) known.clear()
        known.set(text, value)
    }
    return value
}
