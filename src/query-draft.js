// Synchronous opt-in queries still execute observers and the codec. Defer
// detaching an object until the callback first touches that domain. Only
// compare observed/replaced roots, preserving JSON omission and key order.
export function queryDraft(base) {
    const state = {},
        unread = new Map()
    for (const key of Object.keys(base)) {
        const { value, get: read } = Object.getOwnPropertyDescriptor(base, key)
        if (!read && (value === null || typeof value !== 'object')) {
            own(key, value)
            continue
        }
        const get = () => own(key, structuredClone(read ? base[key] : value))
        unread.set(key, get)
        Object.defineProperty(state, key, { get, set: (next) => own(key, next), configurable: true, enumerable: true })
    }
    function own(key, value) {
        unread.delete(key)
        Object.defineProperty(state, key, { value, writable: true, configurable: true, enumerable: true })
        return value
    }
    function borrowed(key) {
        return unread.has(key) && Object.getOwnPropertyDescriptor(state, key)?.get === unread.get(key)
    }
    function unchanged() {
        const keys = Object.keys(base).filter((key) => unread.has(key) || base[key] !== undefined)
        let i = 0
        for (const key of Object.keys(state)) {
            const untouched = borrowed(key)
            if (!untouched && state[key] === undefined) continue
            if (keys[i++] !== key) return false
            if (!untouched && state[key] !== base[key] && JSON.stringify(state[key]) !== JSON.stringify(base[key]))
                return false
        }
        return i === keys.length
    }
    // Only the private projection may borrow. A reference retained by the
    // caller keeps its own accessors, never a mutable view into the store.
    function projection() {
        const result = Object.create(null)
        for (const key of Object.keys(state)) result[key] = borrowed(key) ? base[key] : state[key]
        return result
    }
    return { state, unchanged, projection }
}
