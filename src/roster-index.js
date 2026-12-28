// A published array and its row map point to the same immutable instances.
// Replacing the array invalidates both lookups without an account-wide cache.
const indexes = new WeakMap()
const energySnapshots = new WeakMap()

// Only newly built specifications with already sealed numeric bases can
// cross the commit boundary without a JSON round trip.
export function energySnapshot(specs, actorKey) {
    const snapshot = Object.fromEntries(specs)
    for (const row of specs.values()) {
        if (!Object.isFrozen(row.bases) || typeof row.owner !== 'string' || !Number.isFinite(row.maxSp)) return snapshot
    }
    for (const row of specs.values()) Object.freeze(row)
    energySnapshots.set(Object.freeze(snapshot), actorKey)
    return snapshot
}
export function isEnergySnapshot(value) {
    return energySnapshots.has(value)
}
export function matchesEnergyRoster(value, actorKey) {
    return typeof actorKey === 'string' && energySnapshots.get(value) === actorKey
}

export function indexRoster(group) {
    if (!group || indexes.has(group.value)) return
    indexes.set(group.value, { rows: group.rows })
}
export function findActor(list, guid) {
    const index = indexes.get(list)
    return index ? index.rows.get(guid)?.value : list.find((actor) => actor.guid === guid)
}
// One read pass only: a mutable draft may replace rows between passes.
// Published rosters already own the index. Don't scan an unindexed roster
// until an actual assignment needs resolving.
export function actorGuidMatcher(list, batch) {
    const index = indexes.get(list)
    if (index) return (guid) => index.rows.has(guid)
    if (!batch) return (guid) => list.some((actor) => String(actor.guid) === guid)
    const ids = new Set(list.map((actor) => String(actor.guid)))
    return (guid) => ids.has(guid)
}
export function actorReader(list) {
    const index = indexes.get(list)
    let local
    return (guid) => {
        if (!guid || guid === '0' || !list) return
        if (index) return index.rows.get(guid)?.value
        if (!local) {
            local = new Map()
            for (const row of list) local.set(row.guid, row)
        }
        return local.get(guid)
    }
}
// Lookups within one pass over a sparse copy. An ordinal in the immutable
// source is just a hint: newly added rows or gaps need a current slot map.
export function actorSlotReader(list, base = list) {
    const index = indexes.get(base)
    let slots
    return (guid) => {
        const slot = index?.rows.get(guid)?.ordinal
        if (Number.isInteger(slot) && list[slot]?.guid === guid) return slot
        if (!slots) {
            slots = new Map()
            for (let i = 0; i < list.length; i++) slots.set(list[i].guid, i)
        }
        return slots.get(guid) ?? -1
    }
}
export function actorSlot(list, guid, base = list) {
    // A published ordinal is only a hint. Recheck the current list after edits or a release.
    const slot = indexes.get(base)?.rows.get(guid)?.ordinal
    return Number.isInteger(slot) && list[slot]?.guid === guid ? slot : list.findIndex((row) => row.guid === guid)
}
// Resolve a small set in roster order. On unindexed drafts or stale
// ordinals keep every match, including ambiguous legacy duplicates.
export function actorSlotsFor(list, ids) {
    const slots = []
    if (!ids.size) return slots
    const rows = indexes.get(list)?.rows
    if (rows?.size === list.length) {
        for (const guid of ids) {
            const row = rows.get(guid)
            if (!row) continue
            if (!Number.isInteger(row.ordinal) || list[row.ordinal] !== row.value || row.value.guid !== guid)
                return scan()
            slots.push(row.ordinal)
        }
        return slots.sort((a, b) => a - b)
    }
    return scan()
    function scan() {
        slots.length = 0
        for (let i = 0; i < list.length; i++) if (ids.has(String(list[i].guid))) slots.push(i)
        return slots
    }
}
export function linkedPets(list) {
    const index = indexes.get(list)
    if (!index) return list
    return (index.linked ??= Object.freeze(list.filter((pet) => pet.hero_id && pet.hero_id !== '0')))
}
