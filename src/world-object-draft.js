// Managed requests borrow the published map until the first object edit.
// A legacy reader can mutate nested fields directly, so exposing the plain
// property detaches all remaining rows and disables the sparse write path.
const drafts = new WeakMap(),
    changes = new WeakMap()
function draftOf(state) {
    const draft = drafts.get(state)
    return draft && Object.getOwnPropertyDescriptor(state, 'worldObjects')?.get === draft.open ? draft : undefined
}
function writable(draft) {
    if (draft.rows === draft.base) {
        draft.rows = Object.setPrototypeOf(Object.assign(Object.create(null), draft.base), Object.prototype)
        changes.set(draft.rows, { base: draft.base, keys: draft.keys })
    }
    return draft.rows
}
export function worldDelta(base, rows) {
    const change = changes.get(rows)
    if (change?.base === base) return change.keys
}
export function worldView(state) {
    return draftOf(state)?.rows ?? state.worldObjects
}
export function hasWorldDraft(state) {
    return !!draftOf(state)
}
export function worldSnapshot(state) {
    const draft = draftOf(state)
    if (!draft) return state
    const result = Object.create(null)
    for (const key of Object.keys(state)) result[key] = key === 'worldObjects' ? draft.rows : state[key]
    return result
}
export function manageWorld(state, copy) {
    const base = state.worldObjects
    if (!base || !Object.isFrozen(base)) return
    function replace(value) {
        changes.delete(draft.rows)
        drafts.delete(state)
        Object.defineProperty(state, 'worldObjects', { value, enumerable: true, configurable: true, writable: true })
        return value
    }
    function open() {
        const rows = writable(draft)
        for (const key of Object.keys(rows)) if (!draft.keys.has(key)) rows[key] = copy(rows[key])
        return replace(rows)
    }
    const draft = { base, rows: base, keys: new Set(), open, copy }
    drafts.set(state, draft)
    Object.defineProperty(state, 'worldObjects', { get: open, set: replace, configurable: true, enumerable: true })
    return () => worldSnapshot(state)
}
export function editWorld(state, key) {
    const draft = draftOf(state)
    if (!draft) return state.worldObjects?.[key]
    if (!Object.hasOwn(draft.rows, key)) return
    const rows = writable(draft)
    if (!draft.keys.has(key)) {
        rows[key] = draft.copy(rows[key])
        draft.keys.add(key)
    }
    return rows[key]
}
export function putWorld(state, key, value) {
    const draft = draftOf(state)
    if (!draft) return ((state.worldObjects ??= {})[key] = value)
    const rows = writable(draft)
    // Reinsertions move a string key to the end. Preserve the full order.
    if (!Object.hasOwn(rows, key) && draft.keys.has(key)) changes.delete(rows)
    draft.keys.add(key)
    // A replacement can contain frozen descendants spread from the prior
    // row. Own them too, in case a later legacy handler edits that subtree.
    value = draft.copy(value)
    if (key === '__proto__')
        Object.defineProperty(rows, key, { value, enumerable: true, configurable: true, writable: true })
    else rows[key] = value
    return value
}
export function removeWorld(state, key) {
    const draft = draftOf(state)
    if (!draft) return delete state.worldObjects[key]
    if (!Object.hasOwn(draft.rows, key)) return true
    draft.keys.add(key)
    return delete writable(draft)[key]
}
