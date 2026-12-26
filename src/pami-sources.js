// The request owns its player draft. Several draws or kills can change the
// roster together. Coalesce them without storing an observer flag in SQLite.
const changed = new WeakSet()
export function markPamiHeroChange(state) {
    changed.add(state)
}
export function takePamiHeroChange(state) {
    return changed.delete(state)
}
