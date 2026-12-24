// Saves, decoded packets and drafts are trees of ordinary data. The platform
// clone pays for cycles, transferables and exotic objects on every call;
// anything that is not ordinary data still goes to it.
const plain = (prototype) => prototype === Object.prototype || prototype === null

export function copyData(value) {
    if (value === null || typeof value !== 'object') {
        // Match structuredClone, which rejects these instead of sharing them.
        return typeof value === 'function' || typeof value === 'symbol' ? structuredClone(value) : value
    }
    if (Array.isArray(value)) {
        const length = value.length,
            copy = new Array(length)
        for (let i = 0; i < length; i++) {
            const item = value[i]
            if (item === undefined && !(i in value)) continue
            copy[i] = item === null || typeof item !== 'object' ? primitive(item) : copyData(item)
        }
        return copy
    }
    if (!plain(Object.getPrototypeOf(value))) return structuredClone(value)
    const copy = {}
    for (const key of Object.keys(value)) {
        // Assignment would replace the prototype instead of adding a field.
        if (key === '__proto__') return structuredClone(value)
        const item = value[key]
        copy[key] = item === null || typeof item !== 'object' ? primitive(item) : copyData(item)
    }
    return copy
}
function primitive(value) {
    return typeof value === 'function' || typeof value === 'symbol' ? structuredClone(value) : value
}
