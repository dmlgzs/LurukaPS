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
// Seal a private tree before it is shared between generations.
export function freezeData(value) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) freezeData(value[key])
        Object.freeze(value)
    }
    return value
}
// Compare two trees of ordinary enumerable data, such as a draft and its source.
export function sameData(a, b) {
    if (Object.is(a, b)) return true
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) if (!Object.hasOwn(b, key) || !sameData(a[key], b[key])) return false
    return true
}
