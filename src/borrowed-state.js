import { copyFields } from './shared-draft.js'

// Combat forks deliberately borrow unrelated account roots. Register only
// that fact per report; allocate editors and copies only on an actual write.
const borrowed = new WeakSet()
const editors = new WeakMap()
// V8 and JavaScriptCore word a write to sealed data differently.
const sealedWrite =
    /^(Cannot assign to read only property|Cannot (add|define) property .* is not extensible|Cannot delete property|Cannot redefine property|Cannot set property .* only a getter|Attempted to assign to readonly property|Attempting to define property on object that is not extensible|Attempting to change value of a readonly property|Unable to delete property|Array length is not writable)/
export const isSealedWrite = (error) => error instanceof TypeError && sealedWrite.test(error.message)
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
