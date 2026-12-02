import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requireSkillVisualActor } from './skill-timeline-sync.js'
import { isRetiredTrialActor } from './trial-actors.js'
import { currentCaptureResult } from './pet-capture-scope.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const positive = (v) => Number.isSafeInteger(v) && v > 0
function vector(value) {
    ensure(
        object(value) &&
            Object.entries(value).every(
                ([key, n]) =>
                    ['x', 'y', 'z'].includes(key) && Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff,
            ),
        'Invalid skill position record vector',
        ErrorCode.InvalidArgument,
    )
    return { ...value }
}
function point(value) {
    ensure(
        object(value) &&
            typeof value.index === 'string' &&
            value.index.length > 0 &&
            Buffer.byteLength(value.index, 'utf8') <= 128 &&
            !value.index.includes('\0'),
        'Invalid skill position record key',
        ErrorCode.InvalidArgument,
    )
    return { index: value.index, pos: vector(value.pos), dir: vector(value.dir) }
}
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
    const points = request.skill_move_points.map(point)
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
    const actors =
        old?.map === world.map_id && old.epoch === epoch && old.connection === connection ? { ...old.actors } : {}
    const records = { ...(actors[id] ?? {}) }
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
    world.skillPositionRecords = { map: world.map_id, epoch, connection, actors }
    c.broadcast({ kind: 'map', map: world.map_id, sender: c.id }, 'SCProtoSkillMovePointSync', {
        unit_id: id,
        skill_move_points: points,
    })
}
