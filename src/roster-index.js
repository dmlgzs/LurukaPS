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
export function actorSlot(list, guid) {
    // Persisted ordinals may have gaps after a release.
    const slot = indexes.get(list)?.rows.get(guid)?.ordinal
    return Number.isInteger(slot) && list[slot]?.guid === guid ? slot : list.findIndex((row) => row.guid === guid)
}
export function linkedPets(list) {
    const index = indexes.get(list)
    if (!index) return list
    return (index.linked ??= Object.freeze(list.filter((pet) => pet.hero_id && pet.hero_id !== '0')))
}
