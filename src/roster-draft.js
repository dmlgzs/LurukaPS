import { observedReads, readDraftBranch, readDraftField } from './dirty-rows.js'
import { actorSlot, actorSlotReader, findActor } from './roster-index.js'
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
// A targeted edit replaces only the row in the draft. Never return the
// old indexed object after a satiety debit or another edit in this request.
export function petByGuid(state, guid) {
    const draft = current(state)
    if (draft && draft.rows !== draft.base) return draft.rows[actorSlot(draft.rows, guid, draft.base)]
    return findActor(petView(state), guid)
}
export function petSlotReader(state) {
    return actorSlotReader(petView(state), current(state)?.base)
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
// The allocator has already reserved new GUIDs. Keep the old frozen profiles
// borrowed, and keep new rows writable for the rest of birth/egg settlement.
export function appendPets(state, created) {
    const draft = current(state)
    if (!draft) {
        state.pets.push(...created)
        return
    }
    if (draft.rows === draft.base) draft.rows = draft.base.slice()
    for (const pet of created) {
        draft.keys.add(draft.rows.length)
        draft.rows.push(pet)
    }
}
// Only valid while all edits went through editRow. Opening/replacing the
// list, or changing an identity, requires the complete presentation path.
export function editedPetProfiles(state, accept) {
    const draft = current(state)
    if (!draft?.keys.size || draft.rows.length !== draft.base.length) return
    const profiles = []
    for (const i of [...draft.keys].sort((a, b) => a - b)) {
        const pet = draft.rows[i]
        if (!pet || pet.guid !== draft.base[i]?.guid || (accept && !accept(pet, draft.base[i]))) return
        profiles.push(pet)
    }
    return profiles
}
export function editPet(state, guid, slot) {
    const draft = current(state)
    if (!draft) {
        const rows = state.pets
        if (Number.isInteger(slot) && rows[slot]?.guid === guid) return rows[slot]
        return rows.find((p) => p.guid === guid)
    }
    return editRow(draft, guid, slot)
}
function editRow(draft, guid, slot) {
    const i = Number.isInteger(slot) && draft.rows[slot]?.guid === guid ? slot : actorSlot(draft.rows, guid, draft.base)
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
// The same for the hero list, which sits in a branch of the player. Its draft
// counts as untouched until a row is edited or the list itself is opened.
const heroDrafts = new WeakMap()
export function manageHeroes(info, copy) {
    const base = info.heros
    if (!Array.isArray(base) || !Object.isFrozen(base)) return
    const draft = { base, rows: base, keys: new Set(), copy }
    let closed = false
    function replace(value) {
        closed = true
        Object.defineProperty(info, 'heros', { value, writable: true, configurable: true, enumerable: true })
        return value
    }
    function get() {
        const { rows, keys } = draft
        if (rows === base) return replace(copy(base))
        for (let i = 0; i < rows.length; i++) if (!keys.has(i)) rows[i] = copy(rows[i])
        return replace(rows)
    }
    Object.defineProperty(info, 'heros', { get, set: replace, enumerable: true, configurable: true })
    draft.open = () => !closed && Object.getOwnPropertyDescriptor(info, 'heros')?.get === get
    heroDrafts.set(info, draft)
    return draft
}
// Every hero without copying any. The rows are published data: read only.
export function heroView(state) {
    return readDraftField(readDraftBranch(state.player, 'heros_info'), 'heros')
}
export function editHero(state, guid, slot) {
    const info = state.player.heros_info,
        draft = heroDrafts.get(info)
    return draft?.open() ? editRow(draft, guid, slot) : info.heros.find((hero) => hero.guid === guid)
}
// Change every hero that matches, and copy no other.
export function editHeroes(state, matches, change) {
    for (const [slot, hero] of [...heroView(state)].entries())
        if (matches(hero)) change(editHero(state, hero.guid, slot))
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
