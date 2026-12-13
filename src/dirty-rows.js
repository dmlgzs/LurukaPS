// Revision tokens never retain a save or a previous row. Only immutable
// dictionaries originating in the published index qualify for sparse writes.
const versions = new WeakMap()
const storyFields = ['storyIds', 'storyWatches']
export const historyFields = [...storyFields, 'gacha.history']
export function copyWithHistory(base) {
    const shared = storyFields.filter((key) => versions.has(base[key]))
    const draws = versions.has(base.gacha?.history)
    if (!shared.length && !draws) return structuredClone(base)
    const draft = { ...base }
    if (draws) draft.gacha = { ...base.gacha, history: undefined }
    for (const key of shared) draft[key] = undefined
    const copy = structuredClone(draft)
    for (const key of shared) copy[key] = base[key]
    if (draws) copy.gacha.history = base.gacha.history
    return copy
}

export function publishRows(value) {
    const token = versions.get(value)
    if (token) {
        token.parent = null
        token.keys = null
        token.depth = 0
    } else if (Object.isFrozen(value)) versions.set(value, {})
}

function link(parent, next, keys) {
    Object.freeze(next)
    // Fall back to one full comparison for a long outage. No version
    // chain or failed worker can pin unbounded per-request metadata.
    const depth = (parent.depth ?? 0) + 1
    if (depth <= 128) versions.set(next, { parent, keys, depth })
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
    const base = state[field]
    if (!Object.isFrozen(base)) {
        base[key] = value
        return
    }
    const next = Array.isArray(base) ? base.slice() : { ...base }
    next[key] = Object.freeze(value)
    const parent = versions.get(base)
    if (parent) link(parent, next, [String(key)])
    state[field] = next
}
// The two progress observers replace complete rows and return exactly the
// changed IDs. Existing rows are frozen so an in-place edit cannot leak.
export function observeRows(state, root, field, observe) {
    const source = state[root],
        base = source?.[field]
    const parent = versions.get(base)
    if (!parent) {
        state[root] = structuredClone(source)
        return observe()
    }
    const draft = (state[root] = { ...source })
    const ids = observe()
    if (ids.length) {
        const next = draft[field]
        if (next === base) throw Error('Changed progress did not detach')
        const keys = ids.map(String)
        for (const key of keys) {
            const row = next[key]
            if (row?.leafCounts) Object.freeze(row.leafCounts)
            Object.freeze(row)
        }
        link(parent, next, keys)
    }
    return ids
}

export function writableRows(ledger, field) {
    const rows = ledger[field]
    return versions.has(rows) ? (ledger[field] = { ...rows }) : rows
}

// Walk back to the exact committed ancestor. Eviction, detached copies or
// untracked replacements deliberately use the full diff. A failed G1 does
// not advance the ancestor, so G2 includes both generations on retry.
export function changedRows(base, current) {
    const stop = versions.get(base)
    let token = versions.get(current)
    if (!stop || !token) return
    const keys = new Set()
    while (token !== stop) {
        if (!token.parent) return
        for (const key of token.keys) keys.add(key)
        token = token.parent
    }
    return keys
}
