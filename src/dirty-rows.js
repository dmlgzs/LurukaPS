import { equalData } from './plain-data.js'
import { requestRowWrite, requestProgressWrite, recordRequestSource } from './request-writes.js'
// Revision tokens never retain a save or a previous row. Only immutable
// dictionaries originating in the published index qualify for sparse writes.
const versions = new WeakMap()
// Private row-list edits join the existing sparse publication path. The token
// holds only the immutable ancestor token and positions, not previous saves.
const rowEdits = new WeakMap()
export function recordRowEdit(base, next, position) {
    const previous = rowEdits.get(base),
        parent = versions.get(base) ?? previous?.parent
    if (!parent || !Array.isArray(next)) return
    let edit = rowEdits.get(next)
    if (!edit || edit.parent !== parent) {
        edit = { parent, keys: new Set(previous?.keys) }
        rowEdits.set(next, edit)
    }
    edit.keys.add(String(position))
}
// Trusted observers may inspect a branch without requesting an editable copy.
// A borrowed field belongs to this transaction only. Never mutate or retain it.
const views = new WeakMap()
const branchViews = new WeakMap()
// Read-only stand-ins for a state; see request-watch.js.
export const observedReads = new WeakMap()
export function registerDraftView(state, read, branch) {
    views.set(state, read)
    if (branch) branchViews.set(state, branch)
}
export function readDraftField(state, key) {
    const read = views.get(state)
    return read ? read(key) : state?.[key]
}
// For reading single fields of a large branch, always with readDraftField. An
// opened branch is returned as it is, instead of being put together each time.
export function readDraftBranch(state, key) {
    const branch = branchViews.get(state)
    return branch ? branch(key) : readDraftField(state, key)
}
// Transient metadata follows only trusted combat forks. A draft never writes
// through to the pending generation. Unknown forks and reloads start cold.
const achievementChanges = new WeakMap()
export function forkAchievementSources(base, draft, restored = false) {
    const prior = achievementChanges.get(base)
    if (prior) achievementChanges.set(draft, restored ? { ...prior, entries: entryToken(draft) } : prior)
    else achievementChanges.delete(draft)
    return draft
}
function entryToken(state) {
    const entries = readDraftField(state, 'achievements')?.entries
    return versions.get(entries) ?? entries
}
export function invalidateAchievementSources(state) {
    const prior = achievementChanges.get(state)
    if (prior) achievementChanges.set(state, { ...prior, invalidated: true })
}
export function markAchievementSource(state, source) {
    recordRequestSource(state, source, '@achievement:')
    const prior = achievementChanges.get(state)
    if (prior && !prior.dirty.has(source))
        achievementChanges.set(state, { ...prior, dirty: new Set(prior.dirty).add(source) })
}
// The observer writes only values it has just computed. Record which ledgers it
// produced from which, so its own progress is not mistaken for an outside edit
// that would require every achievement to be computed again. Tokens never hold
// a ledger, and a long chain simply falls back to the full observation.
const observedLedgers = new WeakMap()
function ledgerToken(entries) {
    let token = observedLedgers.get(entries)
    if (!token) observedLedgers.set(entries, (token = { parent: null, depth: 0 }))
    return token
}
export function recordObservedLedger(previous, next) {
    if (!previous || previous === next || !Object.isFrozen(previous) || !Object.isFrozen(next)) return
    const parent = ledgerToken(previous)
    observedLedgers.set(next, parent.depth < 64 ? { parent, depth: parent.depth + 1 } : { parent: null, depth: 0 })
}
export function onlyObserved(before, after) {
    const { entries: previous, ...header } = before ?? {},
        { entries: next, ...current } = after ?? {}
    if (!previous || !next || !equalData(header, current)) return false
    if (previous === next) return true
    const stop = observedLedgers.get(previous)
    let token = observedLedgers.get(next)
    while (token && token !== stop) token = token.parent
    return !!token && Object.isFrozen(previous) && Object.isFrozen(next)
}
export function pendingAchievementSources(state, tables, now, deadlines, ordinary = false) {
    const prior = achievementChanges.get(state)
    if (
        prior &&
        !prior.invalidated &&
        (!prior.entry || ordinary) &&
        prior.tables === tables &&
        prior.owner === readDraftField(state.player, 'basic_info').id &&
        prior.entries === entryToken(state)
    ) {
        if (deadlines && (!Number.isSafeInteger(now) || !prior.deadlines || now < prior.now)) return
        let dirty = prior.dirty
        if (deadlines)
            for (const [source, at] of prior.deadlines) {
                if (at <= now) {
                    if (dirty === prior.dirty) dirty = new Set(dirty)
                    dirty.add(source)
                } else if (!dirty.has(source)) deadlines.set(source, at)
            }
        // Ordinary transactions track item and debt edits directly. Combat
        // forks lack those barriers and must conservatively recheck stock.
        if (ordinary) return dirty
        const items = readBag(state.player)?.items
        if (prior.bag !== versions.get(items) || (items && !trackedRows(items)) || prior.debt || state.mallDebtPack)
            return new Set(dirty).add('card-stock')
        return dirty
    }
}
export function acceptAchievementSources(state, tables, now, deadlines, entrySources) {
    const entries = entryToken(state)
    if (entries)
        achievementChanges.set(state, {
            tables,
            owner: readDraftField(state.player, 'basic_info').id,
            now,
            deadlines,
            entries,
            bag: versions.get(readBag(state.player)?.items),
            debt: !!state.mallDebtPack,
            dirty: entrySources ? new Set(entrySources) : new Set(),
            entry: !!entrySources,
        })
    else achievementChanges.delete(state)
}
// The row engine has consumed its complete write journal. Rebind the accepted
// read tokens to the private next index without changing the old generation.
export function carryAchievementObservation(base, target, entries, items, tables, now, deadlines) {
    const prior = achievementChanges.get(base)
    if (!prior || prior.invalidated || prior.tables !== tables) return false
    if (entries && !trackedRows(entries)) publishRows(entries)
    if (items && !trackedRows(items)) publishRows(items)
    achievementChanges.set(target, {
        ...prior,
        now,
        entry: false,
        entries: versions.get(entries) ?? entries,
        bag: versions.get(items),
        dirty: new Set(),
        deadlines: new Map([...(prior.deadlines ?? []), ...(deadlines ?? [])]),
    })
    return true
}
export function achievementSourcesDue(state, tables, now) {
    const prior = achievementChanges.get(state)
    if (!prior || prior.entry || prior.owner !== state.player?.basic_info?.id) return false
    if (prior.invalidated || prior.tables !== tables) return true
    return now < prior.now || [...(prior.deadlines?.values() ?? [])].some((at) => at <= now)
}
export const trackedRows = (value) => versions.has(value)
// Only the original lazy getter can borrow the published inventory. Detaching,
// deleting or replacing the bag makes the next read see the draft instead.
const bags = new WeakMap()
export function registerBagView(player, bag) {
    if (Object.isFrozen(bag) && trackedRows(bag?.items))
        bags.set(Object.getOwnPropertyDescriptor(player, 'sbag_infos').get, bag)
}
export function readBag(player) {
    return player && (bags.get(Object.getOwnPropertyDescriptor(player, 'sbag_infos')?.get) ?? player.sbag_infos)
}
const rootFields = ['storyIds', 'storyWatches', 'worldObjects', 'pets']
export const managedFields = [...rootFields, 'gacha.history', 'player.sbag_infos.items']
export function copyWithTrackedRows(base) {
    const shared = rootFields.filter((key) => versions.has(base[key]))
    const draws = versions.has(base.gacha?.history)
    const bag = base.player?.sbag_infos
    const items = versions.has(bag?.items)
    if (!shared.length && !draws && !items) return structuredClone(base)
    const draft = { ...base }
    if (items) draft.player = { ...base.player, sbag_infos: { ...bag, items: undefined } }
    if (draws) draft.gacha = { ...base.gacha, history: undefined }
    for (const key of shared) draft[key] = undefined
    const copy = structuredClone(draft)
    if (items) copy.player.sbag_infos.items = bag.items
    for (const key of shared) copy[key] = base[key]
    if (draws) copy.gacha.history = base.gacha.history
    return copy
}

export const stackMaximum = (items) => versions.get(items)?.stackMax
export function publishRows(value, stackMax) {
    const token = versions.get(value)
    if (token) {
        token.parent = null
        token.keys = null
        token.depth = 0
    } else if (Object.isFrozen(value)) versions.set(value, {})
    if (stackMax !== undefined) versions.get(value).stackMax = stackMax
}

function link(parent, next, keys) {
    Object.freeze(next)
    // Fall back to one full comparison for a long outage. No version
    // chain or failed worker can pin unbounded per-request metadata.
    const depth = (parent.depth ?? 0) + 1
    if (depth <= 128) versions.set(next, { parent, keys, depth })
}
// AOI producers replace or append whole receipts, never delete or reorder
// prior keys. The version graph stores only keys, not previous dictionaries.
export function sealSceneRows(base, next, keys) {
    const parent = versions.get(base)
    if (!parent || next === base) return next
    for (const id of keys) {
        const row = next[id]
        if (row.habitat_scope) Object.freeze(row.habitat_scope)
        Object.freeze(row)
    }
    link(parent, next, keys)
    return next
}
// The producer owns the new suffix; no previously stored row may be edited.
export function sealDrawAppend(base, next) {
    const parent = versions.get(base)
    if (!parent) return
    const keys = []
    for (let i = base.length; i < next.length; i++) {
        const row = next[i]
        for (const item of row.item) Object.freeze(item)
        Object.freeze(row.item)
        Object.freeze(row)
        keys.push(String(i))
    }
    link(parent, next, keys)
    return true
}
// Scalar IDs are append-only. Watch events replace a whole flat row.
export function setHistoryRow(state, field, key, value) {
    const base = readDraftField(state, field)
    if (!Object.isFrozen(base)) {
        state[field][key] = value
        return
    }
    const next = Array.isArray(base) ? base.slice() : { ...base }
    next[key] = Object.freeze(value)
    const parent = versions.get(base)
    if (parent) link(parent, next, [String(key)])
    state[field] = next
}
// Only a recast preserves both membership and SQL ordinals. Insertion can
// evict a skill or change numeric key order, so it uses the bounded writer.
export function replaceCooldown(base, id, row) {
    const next = { ...base, [id]: row }
    const parent = versions.get(base)
    if (parent && Object.hasOwn(base, id)) {
        Object.freeze(row)
        link(parent, next, [String(id)])
    }
    return next
}
// Inventory operations append or adjust quantities without removing stacks.
// Identity repair and wholesale replacement stay on the general diff path.
export function editStacks(state, apply) {
    const player = state.player
    const borrowed = !!Object.getOwnPropertyDescriptor(player, 'sbag_infos')?.get
    let bag = readBag(player)
    if (borrowed || Object.isFrozen(bag)) {
        // Own the header without opening the compatibility getter and copying
        // the tracked item array. Unknown mutable header children still detach.
        const items = readDraftField(bag, 'items'),
            header = {}
        for (const key of Object.keys(bag))
            Object.defineProperty(header, key, {
                value: key === 'items' ? undefined : readDraftField(bag, key),
                enumerable: true,
                configurable: true,
                writable: true,
            })
        bag = player.sbag_infos = { ...structuredClone(header), items }
    }
    const base = bag.items
    if (!Object.isFrozen(base)) return apply(base, (row) => row)
    const next = base.slice(),
        keys = new Set()
    const result = apply(next, (row) => {
        if (!Object.isFrozen(row)) return row
        const i = base.indexOf(row)
        if (i < 0) throw Error('Item stack does not belong to this inventory')
        if (next[i] === row) {
            next[i] = { ...row }
            keys.add(String(i))
        }
        return next[i]
    })
    for (let i = base.length; i < next.length; i++) keys.add(String(i))
    if (!keys.size) return result
    const parent = versions.get(base)
    for (const key of keys) {
        const row = next[key]
        if (Object.values(row).some((v) => v !== null && typeof v === 'object' && !Object.isFrozen(v))) {
            bag.items = structuredClone(next)
            return result
        }
        Object.freeze(row)
    }
    if (parent) link(parent, next, [...keys])
    else Object.freeze(next)
    bag.items = next
    for (const key of keys) requestRowWrite(state, 'player.sbag_infos.items', next[key])
    return result
}
// The two progress observers replace complete rows and return exactly the
// changed IDs. Existing rows are frozen so an in-place edit cannot leak.
export function observeRows(state, root, field, observe) {
    const source = readDraftField(state, root),
        base = source?.[field]
    const parent = versions.get(base)
    if (!parent) {
        state[root] = structuredClone(source)
        const ids = observe()
        requestProgressWrite(state, root, field, ids)
        return ids
    }
    const draft = (state[root] = { ...source })
    const ids = observe()
    sealProgressRows(base, draft[field], ids)
    requestProgressWrite(state, root, field, ids)
    return ids
}
// Share the existing progress finalizer with producers that must retain their
// caller-owned ledger header. No second journal or comparison pass is needed.
export function sealProgressRows(base, next, ids) {
    const parent = versions.get(base)
    if (!parent || !ids.length) return next
    if (next === base) throw Error('Changed progress did not detach')
    const keys = ids.map(String)
    for (const key of keys) {
        const row = next[key]
        if (row?.leafCounts) Object.freeze(row.leafCounts)
        Object.freeze(row)
    }
    link(parent, next, keys)
    return next
}

export function writableRows(ledger, field) {
    const rows = readDraftField(ledger, field)
    return versions.has(rows) ? (ledger[field] = { ...rows }) : ledger[field]
}

// Walk back to the exact committed ancestor. Eviction, detached copies or
// untracked replacements deliberately use the full diff. A failed G1 does
// not advance the ancestor, so G2 includes both generations on retry.
export function changedRows(base, current) {
    const stop = versions.get(base)
    const edit = rowEdits.get(current)
    if (stop && edit?.parent === stop && Array.isArray(base) && Array.isArray(current)) {
        const keys = new Set(edit.keys)
        // Later producers may replace/append rows on this private list. Frozen
        // untouched ancestor rows cannot change in place; include every other
        // identity change, including deletions and reordering for caller fallback.
        for (let i = 0; i < Math.max(base.length, current.length); i++) if (base[i] !== current[i]) keys.add(String(i))
        return keys
    }
    let token = versions.get(current)
    if (!stop || !token) return
    const chain = []
    while (token !== stop) {
        if (!token.parent) return
        chain.push(token.keys)
        token = token.parent
    }
    const keys = new Set()
    for (let i = chain.length - 1; i >= 0; i--) for (const key of chain[i]) keys.add(key)
    return keys
}
