import { AsyncLocalStorage } from 'node:async_hooks'

const requests = new AsyncLocalStorage()

export function withCultRankSource(reader, action) {
    const scope = { reader, active: true, states: new WeakMap() }
    return requests.run(scope, () => {
        try {
            return action()
        } finally {
            scope.active = false
        }
    })
}

// Activity rewards and achievements share only the current request's read
// projection. No Store or rank survives into a later request or another Game.
export function scopedCultRankSnapshot(reader, state, id, activityId, now) {
    const scope = requests.getStore()
    if (!scope?.active || scope.reader !== reader) return reader(state, id, activityId, now)
    let cached = scope.states.get(state)
    const revision = state.cultRankRevision ?? 0
    if (!cached || cached.id !== id || cached.now !== now || cached.revision !== revision) {
        cached = { id, now, revision, values: new Map() }
        scope.states.set(state, cached)
    }
    if (!cached.values.has(activityId)) cached.values.set(activityId, reader(state, id, activityId, now))
    return cached.values.get(activityId)
}

export function observedCultRank(state, activityId, now) {
    const scope = requests.getStore()
    if (!scope?.active || typeof scope.reader !== 'function') return undefined
    return scopedCultRankSnapshot(scope.reader, state, state.player.basic_info.id, activityId, now)
}
