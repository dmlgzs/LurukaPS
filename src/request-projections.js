const batches = new WeakMap()
const legacyStats = Object.freeze({ path: 'legacy' })

// Session-local, committed projections. Preparation never changes the live
// cache; a failed codec or transaction simply leaves this plan unreachable.
export class RequestProjections {
    constructor(game, session, now) {
        this.game = game
        this.session = session
        this.owner = session.id
        this.token = session.token
        this.now = now
        this.base = session.requestProjections ?? new Map()
        this.changes = null
    }
    get(key) {
        return this.changes?.has(key) ? this.changes.get(key) : this.base.get(key)
    }
    set(key, value) {
        this.changes ??= new Map()
        this.changes.set(key, value)
    }
    finish(packets, ready = false) {
        batches.set(packets, { plan: this, ready })
        return packets
    }
}
export function publishRequestProjections(session, packets) {
    const batch = batches.get(packets)
    if (!batch) return
    batches.delete(packets)
    const { plan, ready } = batch
    if (session !== plan.session || session.id !== plan.owner || session.token !== plan.token) return
    const next = plan.changes ? new Map(plan.base) : plan.base
    for (const [key, value] of plan.changes ?? []) {
        if (value === undefined) next.delete(key)
        else next.set(key, value)
    }
    session.requestProjections = next
    if (plan.stats) session.lastRequestWorkStats = plan.stats
    else if (ready) session.lastRequestWorkStats = legacyStats
    if (ready)
        session.requestObservation = {
            token: plan.game.store.readCacheToken(session.id),
            tables: plan.game.tables,
            now: plan.now,
        }
}
