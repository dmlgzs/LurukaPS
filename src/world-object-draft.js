import { copyData, copyRows, equalData } from './plain-data.js'
import { requestRowWrite } from './request-writes.js'
import { observedReads } from './dirty-rows.js'
export function aliasWorldDraft(source, target) {
    if (drafts.has(source)) drafts.set(target, drafts.get(source))
}

// Managed requests borrow the published map until the first object edit.
// A legacy reader can mutate nested fields directly, so exposing the plain
// property detaches all remaining rows and disables the sparse write path.
const drafts = new WeakMap(),
    changes = new WeakMap(),
    borrowed = new WeakMap()
export function forkWorldObjects(base, state) {
    const rows = worldView(base)
    if (rows && state.worldObjects === rows) borrowed.set(state, rows)
    return state
}
function draftOf(state) {
    const draft = drafts.get(state)
    return draft && Object.getOwnPropertyDescriptor(state, 'worldObjects')?.get === draft.open ? draft : undefined
}
function writable(draft) {
    if (draft.rows === draft.base) {
        draft.rows = Object.setPrototypeOf(copyRows(draft.base), Object.prototype)
        changes.set(draft.rows, { base: draft.base, keys: draft.keys })
    }
    return draft.rows
}
// Deferred combat forks can borrow the frozen map without registering a
// managed accessor. The explicit writer still has to own both map and row.
// Clone the header once, retain untouched rows and keep the same sparse delta.
function unmanagedWritable(state) {
    const base = state.worldObjects
    if (!base || (!Object.isFrozen(base) && borrowed.get(state) !== base)) return base
    const rows = writable({ base, rows: base, keys: new Set() })
    state.worldObjects = rows
    borrowed.delete(state)
    return rows
}
export function worldDelta(base, rows) {
    const change = changes.get(rows)
    if (change?.base === base) return change.keys
}
// The published map an edited one started from.
export const worldSource = (rows) => changes.get(rows)?.base ?? rows
export function reinsertedWorldKeys(rows) {
    return changes.get(rows)?.moved
}
export function worldView(state) {
    return draftOf(state)?.rows ?? observedReads.get(state)?.('worldObjects') ?? state.worldObjects
}
export function hasWorldDraft(state) {
    return !!draftOf(state)
}
// Keep the persistence delta intact. An editor may retain a row and mutate
// it again after the first notification, so revisit every opened key.
export function worldWriteCheck(state, notify) {
    const draft = draftOf(state)
    if (!draft) return
    const missing = Symbol(),
        saved = new Map()
    const row = (rows, key) => (Object.hasOwn(rows, key) ? rows[key] : missing)
    let previous = draft.base,
        ready = false
    function changed() {
        if (draftOf(state) !== draft) {
            // A legacy accessor detached the map. Rebuild the last checkpoint
            // once, then compare the unrestricted replacement as a whole.
            if (saved.size) {
                previous = { ...previous }
                for (const [key, value] of saved) {
                    if (value === missing) delete previous[key]
                    else Object.defineProperty(previous, key, { value, enumerable: true, configurable: true })
                }
                saved.clear()
            }
            const current = worldView(state)
            if (equalData(previous, current)) return false
            if (ready) notify?.(undefined, previous, current)
            previous = copyData(current)
            return true
        }
        let dirty = false
        for (const key of draft.keys) {
            const current = row(draft.rows, key)
            const before = saved.has(key) ? saved.get(key) : row(previous, key)
            if (equalData(current, before)) continue
            if (ready) notify?.(key, before === missing ? undefined : before, current === missing ? undefined : current)
            saved.set(key, current === missing ? missing : copyData(current))
            dirty = true
        }
        return dirty
    }
    if (draft.keys.size) changed()
    ready = true
    return changed
}
export function worldSnapshot(state, pets) {
    const draft = draftOf(state)
    if (!draft && !pets) return state
    const result = Object.create(null)
    for (const key of Object.keys(state))
        result[key] = key === 'worldObjects' && draft ? draft.rows : key === 'pets' && pets ? pets : state[key]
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
    if (!draft) {
        const base = state.worldObjects,
            value = base?.[key],
            change = changes.get(base)
        if (!Object.hasOwn(base ?? {}, key)) return
        if (
            borrowed.get(state) !== base &&
            !Object.isFrozen(base) &&
            !Object.isFrozen(value) &&
            (!change || change.keys.has(key))
        )
            return value
        const rows = unmanagedWritable(state)
        rows[key] = copyData(value)
        changes.get(rows)?.keys.add(key)
        return rows[key]
    }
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
    if (!draft) {
        const rows = unmanagedWritable(state) ?? (state.worldObjects = {}),
            change = changes.get(rows)
        if (change) {
            if (!Object.hasOwn(rows, key) && change.keys.delete(key) && Object.hasOwn(change.base, key)) {
                change.moved ??= new Set()
                change.moved.add(key)
            }
            change.keys.add(key)
        }
        if (change || Object.isFrozen(value)) value = copyData(value)
        if (key === '__proto__')
            Object.defineProperty(rows, key, { value, enumerable: true, configurable: true, writable: true })
        else rows[key] = value
        requestRowWrite(state, 'worldObjects', value, key)
        return value
    }
    const rows = writable(draft)
    // Reinsertions append in the order of the new writes, not the deletions.
    if (!Object.hasOwn(rows, key) && draft.keys.delete(key) && Object.hasOwn(draft.base, key)) {
        const change = changes.get(rows)
        change.moved ??= new Set()
        change.moved.add(key)
    }
    draft.keys.add(key)
    // A replacement can contain frozen descendants spread from the prior
    // row. Own them too, in case a later legacy handler edits that subtree.
    value = draft.copy(value)
    if (key === '__proto__')
        Object.defineProperty(rows, key, { value, enumerable: true, configurable: true, writable: true })
    else rows[key] = value
    requestRowWrite(state, 'worldObjects', value, key)
    return value
}
export function removeWorld(state, key) {
    const draft = draftOf(state)
    if (!draft) {
        if (!Object.hasOwn(state.worldObjects ?? {}, key)) return true
        const rows = unmanagedWritable(state)
        changes.get(rows)?.keys.add(key)
        return delete rows[key]
    }
    if (!Object.hasOwn(draft.rows, key)) return true
    draft.keys.add(key)
    return delete writable(draft)[key]
}
export function clearMapObjects(state, mapId) {
    const prefix = mapId + ':'
    for (const key of Object.keys(worldView(state) ?? {})) if (key.startsWith(prefix)) removeWorld(state, key)
}
