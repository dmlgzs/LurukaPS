import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requireSkillVisualActor } from './skill-timeline-sync.js'
import { isRetiredTrialActor } from './trial-actors.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { skillPositionPoint, skillPositionLifeScope } from './skill-position-state.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const positive = (v) => Number.isSafeInteger(v) && v > 0
// Current PositionRecorderBehavior.Start0600c646 writes local AliveData first,
// then reports11246;11247 only updates that same named pose cache. These are
// not movement, cast admission, hit reports or a request to perform a skill.
export function recordSkillPosition(c, request) {
    ensure(!c.state.sharedTeamRun, 'Shared skill position reporting is not implemented', ErrorCode.FunctionClosed)
    const raw = request.tar_id
    ensure(
        (typeof raw === 'string' || (typeof raw === 'number' && Number.isSafeInteger(raw))) &&
            /^[1-9]\d*$/.test(String(raw)) &&
            BigInt(raw) < 1n << 64n,
        'Invalid skill position actor identity',
        ErrorCode.InvalidArgument,
    )
    const id = BigInt(raw).toString()
    if (isRetiredTrialActor(c.state, id) || currentCaptureResult(c.state, id)) return
    ensure(
        request.clear === undefined || typeof request.clear === 'boolean',
        'Invalid skill position clear flag',
        ErrorCode.InvalidArgument,
    )
    // Current sender never sets clear and current11247 consumer never reads it.
    ensure(!request.clear, 'Skill position clear semantics are not implemented', ErrorCode.FunctionClosed)
    ensure(
        Array.isArray(request.skill_move_points) &&
            request.skill_move_points.length > 0 &&
            request.skill_move_points.length <= 128,
        'Invalid skill position record list',
        ErrorCode.InvalidArgument,
    )
    const points = request.skill_move_points.map((value) => skillPositionPoint(value))
    if (requireSkillVisualActor(c, id) === false) return
    const world = c.state.world,
        epoch = world.eventEpoch ?? 0
    ensure(
        positive(world.map_id) && Number.isSafeInteger(epoch) && epoch >= 0,
        'Skill position scene is damaged',
        ErrorCode.GameConfig,
    )
    ensure(
        typeof c.combatSessionId === 'string' && c.combatSessionId.length > 0,
        'Skill position connection is unavailable',
        ErrorCode.GameConfig,
    )
    const connection = createHash('sha256').update(c.combatSessionId).digest('hex'),
        old = world.skillPositionRecords
    const same = old?.map === world.map_id && old.epoch === epoch && old.connection === connection
    ensure(
        !same || old.actorScopes === undefined || object(old.actorScopes),
        'Skill position scopes are damaged',
        ErrorCode.GameConfig,
    )
    const actors = same ? { ...old.actors } : {},
        actorScopes = same ? { ...old.actorScopes } : {},
        scope = skillPositionLifeScope(c.state, id),
        records = { ...(scope && actorScopes[id] !== scope ? {} : (actors[id] ?? {})) }
    for (const item of points)
        Object.defineProperty(records, item.index, {
            value: item,
            writable: true,
            configurable: true,
            enumerable: true,
        })
    // LOCAL memory budgets, not an inferred official count or skill formula.
    ensure(
        Object.keys(records).length <= 128 && (Object.hasOwn(actors, id) || Object.keys(actors).length < 1024),
        'Skill position record budget exceeded',
        ErrorCode.InvalidArgument,
    )
    actors[id] = records
    if (scope) actorScopes[id] = scope
    else delete actorScopes[id]
    world.skillPositionRecords = { map: world.map_id, epoch, connection, actors, actorScopes }
    c.broadcast({ kind: 'map', map: world.map_id, sender: c.id }, 'SCProtoSkillMovePointSync', {
        unit_id: id,
        skill_move_points: points,
    })
}
