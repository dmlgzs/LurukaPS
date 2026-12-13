// A published array and its row map point to the same immutable instances.
// Replacing the array invalidates both lookups without an account-wide cache.
const indexes = new WeakMap()

export function indexRoster(group) {
    if (!group || indexes.has(group.value)) return
    indexes.set(group.value, { rows: group.rows })
}
export function findActor(list, guid) {
    const index = indexes.get(list)
    return index ? index.rows.get(guid)?.value : list.find((actor) => actor.guid === guid)
}
export function linkedPets(list) {
    const index = indexes.get(list)
    if (!index) return list
    return (index.linked ??= Object.freeze(list.filter((pet) => pet.hero_id && pet.hero_id !== '0')))
}
