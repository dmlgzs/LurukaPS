import { isDeepStrictEqual } from 'node:util'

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
// Copy a dictionary of thousands of rows, keeping its order. Node adds the
// keys of Object.assign() at more than twice the price of this loop; Bun does
// the opposite.
export const copyRows = process.versions.bun
    ? (rows) => Object.assign(Object.create(null), rows)
    : (rows) => {
          const copy = Object.create(null)
          for (const key in rows) if (Object.hasOwn(rows, key)) copy[key] = rows[key]
          return copy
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
// isDeepStrictEqual() for ordinary trees. Anything unusual, including the Symbol
// columns of the storage view, is still decided by the platform.
export function equalData(a, b) {
    if (a === b) return a !== 0 || Object.is(a, b)
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a !== a && b !== b
    const prototype = Object.getPrototypeOf(a)
    if (prototype !== Object.getPrototypeOf(b)) return isDeepStrictEqual(a, b)
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return isDeepStrictEqual(a, b)
    if (Array.isArray(a)) {
        if (prototype !== Array.prototype || !Array.isArray(b) || a.length !== b.length || keys.length !== a.length)
            return isDeepStrictEqual(a, b)
        for (let i = 0; i < a.length; i++) if (!Object.hasOwn(b, i) || !equalData(a[i], b[i])) return false
    } else {
        if (!plain(prototype) || Array.isArray(b)) return isDeepStrictEqual(a, b)
        for (const key of keys) if (!Object.hasOwn(b, key) || !equalData(a[key], b[key])) return false
    }
    return (
        (!Object.getOwnPropertySymbols(a).length && !Object.getOwnPropertySymbols(b).length) || isDeepStrictEqual(a, b)
    )
}
