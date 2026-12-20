import { immutableObservation } from './immutable-observation.js'

const active = immutableObservation(),
    completed = immutableObservation()
// Derived read-only membership. Accepted IDs stay in the caller's private
// overlay; mutable legacy rows recompute and replacements establish a new token.
export function taskIdIndex(rows, finished = false) {
    return (finished ? completed : active)(rows, [rows], () => {
        const ids = new Set((finished ? (rows ?? []).filter((r) => r.count > 0) : rows).map((r) => r.task_id))
        return Object.freeze({ has: (id) => ids.has(id) })
    })
}
