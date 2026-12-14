import { trackedRows, registerBagView } from './dirty-rows.js'
import { manageWorld, worldView } from './world-object-draft.js'
import { managePets, petView } from './roster-draft.js'

const views = new WeakMap()
const wrapped = new WeakMap()
// The achievement observer wraps a lazy getter. Only that exact getter can
// still represent the unread branch, and own() revokes it on first access.
export function trackDraftGetter(get, original) {
    if (original) wrapped.set(get, original)
}
// Trusted observers may inspect a branch without requesting an editable copy.
// Replacements, deletions and already opened branches always read the draft.
// The returned value must not be mutated or retained beyond this transaction.
export function readDraftField(state, key) {
    const read = views.get(state)
    return read ? read(key) : state[key]
}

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
                local &&
                ['player', 'home', 'combat'].includes(key) &&
                source &&
                Object.getPrototypeOf(source) === Object.prototype
            ) {
                // A request can update one lease without opening inventory, work queues or hit history.
                const child = queryDraft(source)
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
        if (!unread.has(key)) return false
        const getter = Object.getOwnPropertyDescriptor(state, key)?.get
        return getter === unread.get(key) || wrapped.get(getter) === unread.get(key)
    }
    // Do not invoke the writable accessors just to compare or publish a read.
    function view(key) {
        if (key === 'worldObjects') return worldView(state)
        if (key === 'pets') return petView(state)
        return state[key]
    }
    function unchanged() {
        const keys = Object.keys(base).filter((key) => unread.has(key) || base[key] !== undefined)
        let i = 0
        for (const key of Object.keys(state)) {
            const untouched = borrowed(key)
            const value = untouched ? undefined : view(key)
            if (!untouched && value === undefined) continue
            if (keys[i++] !== key) return false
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
        const result = Object.create(null)
        for (const key of Object.keys(state)) {
            const child = branches.get(key)
            const value = borrowed(key) ? base[key] : view(key)
            result[key] = child && child.state === value ? child.projection() : value
        }
        return result
    }
    views.set(state, (key) => (borrowed(key) ? base[key] : view(key)))
    return { state, unchanged, projection, borrowed }
}
