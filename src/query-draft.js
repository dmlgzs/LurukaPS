import { trackedRows, registerBagView, registerDraftView } from './dirty-rows.js'
import { manageWorld, worldView } from './world-object-draft.js'
import { managePets, petView } from './roster-draft.js'

export { readDraftField } from './dirty-rows.js'

// Synchronous opt-in queries still execute observers and the codec. Defer
// detaching an object until the callback first touches that domain. Only
// compare observed/replaced roots, preserving JSON omission and key order.
export function queryDraft(base, managedRows = false, local = false) {
    const state = {},
        unread = new Map(),
        branches = new Map()
    for (const key of Object.keys(base)) {
        const { value, get: read } = Object.getOwnPropertyDescriptor(base, key)
        if (managedRows && (key === 'worldObjects' || key === 'pets') && trackedRows(value)) {
            own(key, value)
            if (key === 'worldObjects') manageWorld(state, structuredClone)
            else managePets(state, structuredClone)
            continue
        }
        if (!read && (value === null || typeof value !== 'object')) {
            own(key, value)
            continue
        }
        const get = () => {
            const source = read ? base[key] : value
            if (
                (local === true ? ['player', 'home', 'combat'].includes(key) : local === 2) &&
                source &&
                Object.getPrototypeOf(source) === Object.prototype &&
                (local === true || Object.keys(source).length <= 32)
            ) {
                // Keep small domain envelopes lazy down to their actual write.
                // Arrays and large record directories retain the existing owned-copy path.
                const child = queryDraft(source, false, 2)
                if (key === 'player' && child.borrowed('sbag_infos')) registerBagView(child.state, source.sbag_infos)
                branches.set(key, child)
                return own(key, child.state)
            }
            return own(key, structuredClone(source))
        }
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
    // Do not invoke the writable accessors just to compare or publish a read.
    function view(key) {
        if (key === 'worldObjects') return worldView(state)
        if (key === 'pets') return petView(state)
        return state[key]
    }
    function unchanged(except) {
        const keys = Object.keys(base).filter((key) => unread.has(key) || base[key] !== undefined)
        let i = 0
        for (const key of Object.keys(state)) {
            const untouched = borrowed(key)
            const value = untouched ? undefined : view(key)
            if (!untouched && value === undefined) continue
            if (keys[i++] !== key) return false
            if (except?.has(key)) continue
            const child = branches.get(key)
            if (child && child.state === value) {
                if (!child.unchanged()) return false
                continue
            }
            if (!untouched && value !== base[key] && JSON.stringify(value) !== JSON.stringify(base[key])) return false
        }
        return i === keys.length
    }
    // Only the private projection may borrow. A reference retained by the
    // caller keeps its own accessors, never a mutable view into the store.
    function projection() {
        const result = Object.create(Object.getPrototypeOf(base))
        for (const key of Object.keys(state)) {
            const child = branches.get(key)
            const value = borrowed(key) ? base[key] : view(key)
            Object.defineProperty(result, key, {
                value: child && child.state === value ? child.projection() : value,
                writable: true,
                configurable: true,
                enumerable: true,
            })
        }
        return result
    }
    registerDraftView(state, (key) => {
        if (borrowed(key)) return base[key]
        const value = view(key),
            child = branches.get(key)
        // Trusted source observers read the current transaction projection.
        // Selecting an unrelated source must not open its writable branch.
        return child && child.state === value ? child.projection() : value
    })
    return { state, unchanged, projection, borrowed }
}
