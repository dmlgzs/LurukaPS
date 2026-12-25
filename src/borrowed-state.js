import { copyFields } from './shared-draft.js'

// Combat forks deliberately borrow unrelated account roots. Register only
// that fact per report; allocate editors and copies only on an actual write.
const borrowed = new WeakSet()
const editors = new WeakMap()
export function markBorrowedState(state) {
    borrowed.add(state)
    return state
}
export function editStatePath(state, path) {
    const shared = borrowed.has(state)
    let owned = editors.get(state),
        parent = state
    for (const key of path) {
        let value = parent?.[key]
        if (!value || typeof value !== 'object') return value
        if (Object.isFrozen(value) || (shared && !owned?.has(value))) {
            value = Array.isArray(value) ? value.slice() : copyFields(value)
            const descriptor = Object.getOwnPropertyDescriptor(parent, key)
            if (descriptor?.get && !descriptor.set)
                Object.defineProperty(parent, key, {
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                })
            else parent[key] = value
            if (!owned) editors.set(state, (owned = new WeakSet()))
            owned.add(value)
        }
        parent = value
    }
    return parent
}
