// Asked by a timed refresh that is about to replace the object. It notes the
// postponed refresh, and for an egg its spawn group, until the lock is released.
export function holdRefresh(locks, id, eggGroup = 0) {
    if (!locks?.ids.has(id)) return false
    locks.held.set(id, eggGroup)
    return true
}
