// The request owns its player draft. Several draws or kills can change the
// roster together. Coalesce them without storing an observer flag in SQLite.
const changed = new WeakSet()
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
