// The request owns its player draft. Several draws or kills can change the
// roster together. Coalesce them without storing an observer flag in SQLite.
const changed = new WeakSet()
// Multiple grants in one command or award share the final 5008. Game also
// initializes any appended heroes that still have no battle record.
export function queueGrantedHeroes(c, rewards) {
    for (const item of rewards) {
        if (item.itemtype !== 1) continue
        const update = (c.heroGrowth ??= { owners: new Set(), attributesChanged: false })
        update.owners.add(item.guid)
        update.skipHeroProfile = false
    }
}
// Mail can run before journey and achievements. Consume their signals separately.
const favorLevels = new WeakSet()
export function markHeroFavorLevelChange(state) {
    favorLevels.add(state)
    markPamiHeroChange(state)
}
export function takeHeroFavorLevelChange(state) {
    return favorLevels.delete(state)
}
export function markPamiHeroChange(state) {
    changed.add(state)
}
export function takePamiHeroChange(state) {
    return changed.delete(state)
}
