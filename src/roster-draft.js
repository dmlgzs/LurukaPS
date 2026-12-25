import { observedReads } from './dirty-rows.js'
// Borrow an immutable roster until the first targeted edit. Unmigrated
// handlers may mutate nested fields or splice the array, so ordinary access
// must detach every remaining row and discard the sparse write hint.
const drafts = new WeakMap(),
    edits = new WeakMap()
export function aliasPetDraft(source, target) {
    if (drafts.has(source)) drafts.set(target, drafts.get(source))
}
function current(state) {
    const draft = drafts.get(state)
    if (draft && Object.getOwnPropertyDescriptor(state, 'pets')?.get === draft.open) return draft
}
export function petView(state) {
    return current(state)?.rows ?? observedReads.get(state)?.('pets') ?? state.pets
}
export function petProjection(state) {
    const draft = current(state)
    if (!draft) return state.pets
    if (draft.rows !== draft.base) edits.set(draft.rows, { base: draft.base, keys: draft.keys })
    return draft.rows
}
export function hasPetDraft(state) {
    return !!current(state)
}
export function editPet(state, guid, slot) {
    const draft = current(state)
    if (!draft) return state.pets.find((p) => p.guid === guid)
    const i =
        Number.isInteger(slot) && draft.rows[slot]?.guid === guid ? slot : draft.rows.findIndex((p) => p.guid === guid)
    if (i < 0) return
    if (draft.rows === draft.base) draft.rows = draft.base.slice()
    if (!draft.keys.has(i)) {
        draft.rows[i] = draft.copy(draft.rows[i])
        draft.keys.add(i)
    }
    return draft.rows[i]
}
// Change every pet that matches, and copy no other.
export function editPets(state, matches, change) {
    for (const [slot, pet] of [...petView(state)].entries()) if (matches(pet)) change(editPet(state, pet.guid, slot))
}
export function petDelta(base, rows) {
    const change = edits.get(rows)
    if (change?.base === base) return change.keys
}
export function managePets(state, copy) {
    const base = state.pets
    if (!Array.isArray(base) || !Object.isFrozen(base)) return
    function replace(value) {
        drafts.delete(state)
        Object.defineProperty(state, 'pets', { value, writable: true, configurable: true, enumerable: true })
        return value
    }
    function open() {
        const { rows, keys } = draft
        if (rows === base) return replace(copy(base))
        for (let i = 0; i < rows.length; i++) if (!keys.has(i)) rows[i] = copy(rows[i])
        return replace(rows)
    }
    const draft = { base, rows: base, keys: new Set(), copy, open }
    drafts.set(state, draft)
    Object.defineProperty(state, 'pets', {
        get: open,
        set: replace,
        enumerable: true,
        configurable: true,
    })
    return () => {
        if (current(state) !== draft) return
        replace(petProjection(state))
    }
}
