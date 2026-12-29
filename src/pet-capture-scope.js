import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './dirty-rows.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0
export function sameCaptureSpawnScope(a, b) {
    return !!(
        a &&
        b &&
        a.runtime_epoch === b.runtime_epoch &&
        a.generation === b.generation &&
        a.scope_key === b.scope_key
    )
}
export function captureSpawnScope(state, id, map = state.world.map_id) {
    const battle = state.combat
    if (battle?.map_id !== map || !positive(battle.runtimeEpoch)) return null
    const activation = battle.enemyActivations?.[combatEnemyRoot(id)]
    return {
        runtime_epoch: battle.runtimeEpoch,
        generation: activation?.generation ?? 0,
        scope_key: activation?.scopeKey ?? '',
    }
}

// A successful catch is permanent history, but its tombstone belongs only to
// the admitted scene/wave. Static world UUIDs are reused on later spawns.
export function currentCaptureResult(state, value, map) {
    const id = String(value ?? '0')
    const result = readDraftField(state, 'petCaptureResults')?.[id]
    if (!result || !/^\d+$/.test(id)) return null // private history namespace is never an actor.
    // A tracker can inspect another map without copying the entire account.
    map ??= state.world.map_id
    if (result.map_id !== map) return null
    const current = captureSpawnScope(state, id, map)
    if (!current) return result // no proof of a new admitted scene yet.
    if (result.capture_scope) {
        ensure(
            positive(result.capture_scope.runtime_epoch) &&
                Number.isSafeInteger(result.capture_scope.generation) &&
                result.capture_scope.generation >= 0 &&
                typeof result.capture_scope.scope_key === 'string',
            'Saved catch spawn scope is malformed',
            ErrorCode.GameConfig,
        )
        if (result.capture_scope.runtime_epoch !== current.runtime_epoch) return null
        if (
            positive(result.capture_scope.generation) &&
            positive(current.generation) &&
            (result.capture_scope.generation !== current.generation ||
                result.capture_scope.scope_key !== current.scope_key)
        )
            return null
        return result
    }
    // Legacy receipts have seconds only. Equal-second events remain captured;
    // only a provably later authoritative runtime supersedes their tombstone.
    const start = Number(state.combat.runtimeActivatedAtMs)
    return positive(result.time) && positive(start) && result.time < Math.floor(start / 1000) ? null : result
}

export function clearSupersededCaptureTombstone(state, id) {
    const receipt = readDraftField(state, 'petCaptureResults')?.[id],
        battle = state.combat
    if (!receipt || receipt.map_id !== state.world.map_id || !battle || currentCaptureResult(state, id)) return
    for (const name of ['entities', 'enemyTerminals']) {
        if (battle[name]?.[id]?.captured !== true) continue
        battle[name] = { ...battle[name] }
        delete battle[name][id]
    }
}
