// A scene entry gets a fresh uint64 key. Keep lock sets in the committed
// session projections, never in the persistent ecology/reward ledger.
import { RequestProjections } from './request-projections.js'
import policy from '../configs/ecology-repeat-policy.json' with { type: 'json' }

export const lockProjection = 'world-ecology-locks'
let scopeSequence = BigInt(Date.now()) * 1000n

export function beginEcologyScope(c, enabled) {
    if (!c.stageProjection) return
    const scope = enabled ? { id: String(++scopeSequence), mapId: c.state.world.map_id, points: new Map() } : undefined
    c.stageProjection(lockProjection, scope)
    return scope?.id
}

export function holdEcologyEvent(scope, mapId, event) {
    return (
        policy.lockedRefresh === 'defer-until-unlocked' &&
        scope?.mapId === mapId &&
        scope.points.get(event.id) === (event.generation ?? 0)
    )
}

// Only confirmed current points are returned. Old or foreign generations
// cannot clear a newer lock. An already satisfied operation is idempotent.
export function syncEcologyLocks(c, r) {
    const scope = c.readProjection(lockProjection)
    const result = { is_lock: r.is_lock ?? false, success_points: [] }
    if (!scope || scope.id !== r.scope_id || scope.mapId !== c.state.world.map_id) return result
    const ledger = c.state.ecology
    if (!ledger?.visible?.length) return result
    const visible = new Set(ledger.visible)
    const seen = new Set()
    let next
    for (const point of r.points ?? []) {
        const id = point.id,
            generation = point.generation ?? 0
        if (seen.has(id) || !visible.has(id)) continue
        const event = ledger.events[id]
        if (
            event?.id !== id ||
            (event.generation ?? 0) !== generation ||
            c.tables.find('world_eep', id)?.worldMapID !== scope.mapId
        )
            continue
        seen.add(id)
        result.success_points.push({ id, generation })
        const current = scope.points.get(id)
        if (result.is_lock ? current === generation : current !== generation) continue
        next ??= new Map(scope.points)
        if (result.is_lock) next.set(id, generation)
        else next.delete(id)
    }
    if (next) c.stageProjection(lockProjection, { ...scope, points: next })
    return result
}

// The client may send many lock transitions during travel. Scope changes
// become visible only after encoding the reply, including on the read path.
export function replyEcologyLocks(game, session, handler, request, now, reply) {
    const plan = new RequestProjections(game, session, now, false)
    return game.store.read(
        session.id,
        (state) => {
            const result = handler(
                {
                    tables: game.tables,
                    state,
                    readProjection: (key) => plan.get(key),
                    stageProjection: (key, value) => plan.set(key, value),
                },
                request,
            )
            return plan.finish([reply(result)])
        },
        { cacheKey: session },
    )
}
