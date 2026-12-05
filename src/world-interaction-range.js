import policy from '../configs/world-interaction-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'

export function worldInteractionRange(baseCm, { hud = false } = {}) {
    ensure(
        policy.version === 1 && Number.isSafeInteger(policy.distanceToleranceCm) && policy.distanceToleranceCm >= 0,
        'LOCAL world interaction tolerance configuration invalid',
        ErrorCode.GameConfig,
    )
    ensure(Number.isFinite(baseCm) && baseCm > 0, 'World interaction range invalid', ErrorCode.GameConfig)
    // CBT3 WorldInteractHudField.UpdateField (06024b3f) adds ten metres.
    // Intro buttons can invoke interaction from that HUD field. Matching it is
    // client-derived compatibility; the extra tolerance is a separate LOCAL policy.
    return baseCm + (hud ? 1000 : 0) + policy.distanceToleranceCm
}

const point = (value) =>
    value &&
    ['x', 'y', 'z'].every((key) => Number.isFinite(value[key]) && Math.abs(value[key]) <= Number.MAX_SAFE_INTEGER)
        ? { x: value.x, y: value.y, z: value.z }
        : undefined

export function requireWorldInteractionRange(
    c,
    {
        position,
        baseCm,
        hud = false,
        allowRemote = false,
        scope,
        targetId,
        spawnerId,
        objectType,
        dungeonId,
        requestPosition,
        requestObjectPosition,
        message = 'Object is too far away',
    },
) {
    const allowed = worldInteractionRange(baseCm, { hud })
    if (allowRemote) return
    const player = point(c.state.world.pos),
        target = point(position)
    ensure(player && target, 'World interaction position is invalid', ErrorCode.GameConfig)
    const squared = ['x', 'y', 'z'].reduce((sum, key) => sum + (player[key] - target[key]) ** 2, 0)
    if (squared <= allowed ** 2) return
    const error = new GameError(message, ErrorCode.InteractDistanceTooFar),
        world = c.state.world
    // Copy only bounded positional evidence at the rejection. Never retain a
    // live draft/state reference or trust a request's object position as the
    // player's authoritative position.
    error.interactionContext = {
        scope,
        map_id: world.map_id,
        target_id: targetId,
        spawner_id: spawnerId,
        object_type: objectType,
        dungeon_id: dungeonId,
        units: 'centimetres',
        player_pos: player,
        target_pos: target,
        distance_cm: Math.sqrt(squared),
        allowed_cm: allowed,
        base_cm: baseCm,
        hud_allowance_cm: hud ? 1000 : 0,
        tolerance_cm: policy.distanceToleranceCm,
        accepted_clock: c.now,
        request_pos: point(requestPosition),
        request_object_pos: point(requestObjectPosition),
        scene_started_at: world.scene_transition?.started_at,
        loaded_map_id: world.map_load_finished?.map_id,
        map_loaded_at: world.map_load_finished?.time,
        client_loaded: world.client_loaded,
    }
    throw error
}
