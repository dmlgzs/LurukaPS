const batches = new WeakMap()
const legacyStats = Object.freeze({ path: 'legacy' })

// Session-local, committed projections. Preparation never changes the live
// cache; a failed codec or transaction simply leaves this plan unreachable.
export class RequestProjections {
    constructor(game, session, now, captureSources = true) {
        this.game = game
        this.session = session
        this.owner = session.id
        this.token = session.token
        this.now = now
        const binding = session.requestProjectionOwner
        this.base =
            binding?.id === session.id && binding.token === session.token && binding.tables === game.tables
                ? (session.requestProjections ?? new Map())
                : new Map()
        this.sources = captureSources ? game.store.requestSources(session.id) : undefined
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
        this.ready = ready
        batches.set(packets, { plan: this, ready })
        return packets
    }
}
// Native state-only updates keep the prior observation clock and projections.
// Publish only its new store token; no row plan or second source receipt is needed.
export function retainRequestObservation(game, session, packets, observation, stats) {
    batches.set(packets, {
        native: true,
        game,
        session,
        owner: session.id,
        token: session.token,
        tables: game.tables,
        observation,
        stats,
    })
    return packets
}
export function publishRequestProjections(session, packets) {
    const batch = batches.get(packets)
    if (!batch) {
        session.lastRequestWorkStats = legacyStats
        return
    }
    batches.delete(packets)
    if (batch.native) {
        if (
            session !== batch.session ||
            session.id !== batch.owner ||
            session.token !== batch.token ||
            batch.game.tables !== batch.tables
        )
            return
        session.lastRequestWorkStats = batch.stats
        if (batch.observation && session.requestObservation === batch.observation)
            session.requestObservation = { ...batch.observation, token: batch.game.store.readCacheToken(session.id) }
        return
    }
    const { plan, ready } = batch
    if (session !== plan.session || session.id !== plan.owner || session.token !== plan.token) return
    const next = plan.changes ? new Map(plan.base) : plan.base
    for (const [key, value] of plan.changes ?? []) {
        if (value === undefined) next.delete(key)
        else next.set(key, value)
    }
    session.requestProjections = next
    session.requestProjectionOwner = { id: session.id, token: session.token, tables: plan.game.tables }
    if (plan.stats) session.lastRequestWorkStats = plan.stats
    else if (ready) session.lastRequestWorkStats = legacyStats
    if (ready) {
        if (plan.consumesSources || !plan.stats) plan.game.store.acknowledgeRequestSources(session.id, plan.sources)
        session.requestObservation = {
            token: plan.game.store.readCacheToken(session.id),
            tables: plan.game.tables,
            now: plan.now,
            owner: session.id,
            connection: session.token,
        }
    }
}
