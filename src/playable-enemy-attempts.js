// Playable enemies keep their identities, because the client may reuse the ones
// it already fetched. A new attempt therefore changes the activation scope, and
// activateCombatGroup then clears the previous attempt's damage and deaths.
export const playableEnemyScope = (key, source, entry) =>
    `playable:${key}:${source.container}:${entry.created_at}:${entry.config_fingerprint}` +
    (entry.attempt ? `:${entry.attempt}` : '')

const fallen = (state, entry) =>
    entry.entities?.some(({ uuid }) => {
        const enemy = state.combat?.entities?.[uuid]
        return !!state.combat?.enemyTerminals?.[uuid] || (!!enemy && (enemy.hp === 0 || enemy.alive_state === 1))
    })
// Starts a new attempt for the given playables on the current map. Untouched
// rosters are left alone.
export function restartPlayableEnemies(state, playIds) {
    const wanted = new Set([...playIds].map(Number)),
        map = String(state.world.map_id)
    let changed = false
    for (const [key, entry] of Object.entries(state.playableEnemies ?? {})) {
        const [mapId, , playId] = key.split(':')
        if (mapId !== map || !wanted.has(Number(playId)) || !fallen(state, entry)) continue
        state.playableEnemies[key] = { ...entry, attempt: (entry.attempt ?? 0) + 1 }
        changed = true
    }
    return changed
}
// A client that logs in again builds an unfinished playable from its first
// step, so one that never got past step 0 needs its enemies back.
export function restartUnprogressedPlayables(state) {
    const runs = Object.values(state.playableRuns ?? {}).filter(
        (run) => run.status === 1 && !run.finish_step && run.map_id === state.world.map_id,
    )
    return (
        runs.length > 0 &&
        restartPlayableEnemies(
            state,
            runs.map((run) => run.play_id),
        )
    )
}
