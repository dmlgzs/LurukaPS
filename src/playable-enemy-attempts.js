import { activateCombatGroup, combatEnemyRoot } from './combat-enemy-lifecycle.js'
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
// Escort and similar playables stay at step 0 until the client reports the
// last step. An interrupted run therefore rebuilds from the start, and any
// group that already entered combat must receive a new activation scope.
const engaged = (state, entry) =>
    fallen(state, entry) ||
    entry.entities?.some(({ uuid }) => {
        const root = combatEnemyRoot(uuid)
        return (
            !!state.combat?.enemyActivations?.[root] ||
            !!state.combat?.breakValues?.[uuid] ||
            !!state.combat?.entities?.[uuid]
        )
    })
// The client batches its create requests, so an enemy may join the fight before
// one arrives. Until the new attempt is active the group still counts as beaten
// and that relation would be refused, ending the fight as it starts.
function activateAttempt(state, key, entry) {
    const battle = state.combat
    if (battle?.map_id !== state.world.map_id) return
    const packs = new Map()
    for (const source of entry.entities) {
        const root = combatEnemyRoot(source.uuid)
        if (!packs.has(root)) packs.set(root, { source, ids: [] })
        packs.get(root).ids[source.slot] = source.config_id
    }
    for (const [root, { source, ids }] of packs)
        if (battle.enemyActivations?.[root])
            activateCombatGroup(state, {
                root,
                scopeKey: playableEnemyScope(key, source, entry),
                packIds: ids,
                activatedAtMs: entry.created_at * 1000,
                sourceKind: 'playable',
            })
}
// Starts a new attempt for the given playables on the current map. Untouched
// rosters are left alone.
export function restartPlayableEnemies(state, playIds) {
    const wanted = new Set([...playIds].map(Number)),
        map = String(state.world.map_id)
    let changed = false
    for (const [key, entry] of Object.entries(state.playableEnemies ?? {})) {
        const [mapId, , playId] = key.split(':')
        if (mapId !== map || !wanted.has(Number(playId)) || !engaged(state, entry)) continue
        const next = { ...entry, attempt: (entry.attempt ?? 0) + 1 }
        state.playableEnemies[key] = next
        activateAttempt(state, key, next)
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
