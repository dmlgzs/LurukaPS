import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const validScope = (scope) =>
    scope &&
    typeof scope === 'object' &&
    !Array.isArray(scope) &&
    positive(scope.runtime_epoch) &&
    positive(scope.generation) &&
    typeof scope.scope_key === 'string' &&
    scope.scope_key.length > 0 &&
    scope.scope_key.length <= 512

// EnemyGroupSync takes visibility from world_indexes. A zero FObjInfo
// can carry per-slot data without naming a monster or reporting its death.
export function isEnemySlotPlaceholder(row) {
    return !!row && String(row.uid ?? 0) === '0' && !row.enemy_pack && !row.id && !row.hp && !row.alive_state
}

// Only the existing authoritative scene/group producer supplies these fields.
// Neither a world object's ordinary time nor its template HP is a generation.
export function trackingSpawnIdentity(state, id, packId) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)],
        slot = Number((BigInt(id) >> 32n) & 0xffffffn)
    if (
        battle?.map_id !== state.world.map_id ||
        !positive(battle.runtimeEpoch) ||
        !activation?.active ||
        activation.packIds?.[slot] !== packId
    )
        return null
    const scope = {
        runtime_epoch: battle.runtimeEpoch,
        generation: activation.generation,
        scope_key: activation.scopeKey,
    }
    ensure(validScope(scope), 'Current tracking spawn scope is malformed', ErrorCode.GameConfig)
    return { scope, activatedAtMs: activation.activatedAtMs }
}

export function supersedesTrackingDeath(receipt, identity) {
    const saved = receipt.spawn_scope
    if (saved !== undefined) ensure(validScope(saved), 'Saved tracking death scope is malformed', ErrorCode.GameConfig)
    if (!identity) return false
    const current = identity.scope
    if (saved)
        return (
            current.runtime_epoch > saved.runtime_epoch ||
            (current.runtime_epoch === saved.runtime_epoch && current.generation > saved.generation)
        )
    // Old receipts only have seconds. A later authoritative admission must
    // prove strict ordering; equal-second and unknown legacy records stay dead.
    if (!Number.isSafeInteger(receipt.time) || receipt.time <= 0) return false
    const stamp = String(identity.activatedAtMs ?? '')
    ensure(
        /^\d+$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Tracking activation timestamp is malformed',
        ErrorCode.GameConfig,
    )
    return BigInt(stamp) / 1000n > BigInt(receipt.time)
}

export function trackingDeathBlocks(state, map, id, packId) {
    const receipt = state.petTrackingDeaths?.[map]?.[id]
    if (!receipt) return false
    const identity = map === state.world.map_id ? trackingSpawnIdentity(state, id, packId) : null
    if (!supersedesTrackingDeath(receipt, identity)) return true
    const battle = state.combat,
        terminal = battle.enemyTerminals?.[id],
        entity = battle.entities?.[id]
    if (terminal?.generation === identity.scope.generation && terminal.pack_id === packId && terminal.hp === 0)
        return true
    if (entity)
        return entity.pack_id !== packId || !(entity.hp > 0) || entity.alive_state !== 0 || entity.captured === true
    // AOI deliberately avoids filling the bounded HP mutation cache on a pure
    // appearance. Its published identity plus a newer active generation is
    // sufficient only when no current death/invalid cached actor overrides it.
    const presented = state.combatEnemyPresentations?.[map]?.[id]
    return presented?.runtimeEpoch !== identity.scope.runtime_epoch || presented.pack_id !== packId
}
