import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requireSkillVisualActor } from './skill-timeline-sync.js'
import { isRetiredTrialActor } from './trial-actors.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'

const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
function identity(value, label, zero = false) {
    ensure(
        (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) &&
            /^(0|[1-9]\d*)$/.test(String(value)) &&
            BigInt(value) < 1n << 64n &&
            (zero || BigInt(value) > 0n),
        'Invalid bullet link ' + label,
        ErrorCode.InvalidArgument,
    )
    return BigInt(value).toString()
}
function bulletIdentity(c, value) {
    const id = identity(value, 'bullet identity'),
        n = BigInt(id)
    ensure(
        n >> 56n === 16n && (n & 0xffffffffn) === BigInt(c.id),
        'Bullet link is outside the current player bullet namespace',
        ErrorCode.InvalidTarget,
    )
    return id
}
function knownOwner(c, id, owner, scope) {
    const known = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat.bullets?.[id] : undefined
    if (!known || !sameBulletSourceScope(known.source_scope, scope)) return
    ensure(
        object(known) &&
            typeof known.unit_id === 'string' &&
            /^[1-9]\d*$/.test(known.unit_id) &&
            BigInt(known.unit_id) < 1n << 64n,
        'Recorded bullet link owner is damaged',
        ErrorCode.GameConfig,
    )
    ensure(
        BigInt(known.unit_id).toString() === owner,
        'Bullet link source belongs to another actor',
        ErrorCode.InvalidTarget,
    )
}
function position(value) {
    ensure(object(value), 'Invalid bullet link position', ErrorCode.InvalidArgument)
    ensure(
        Object.entries(value).every(
            ([key, n]) =>
                ['x', 'y', 'z'].includes(key) && Number.isSafeInteger(n) && n >= -0x80000000 && n <= 0x7fffffff,
        ),
        'Invalid bullet link position',
        ErrorCode.InvalidArgument,
    )
    return { ...value }
}

// Local LinkBulletSystem has already installed this visual node. 11159 ignores
// the main-controlled parent and caches a missing remote parent/target. This
// relay neither admits damage nor invents a bullet when11108 has not arrived.
export function syncBulletLinkVisual(c, request) {
    ensure(!c.state.sharedTeamRun, 'Shared bullet link visuals are not implemented', ErrorCode.FunctionClosed)
    const owner = identity(request.uid ?? '0', 'owner', true)
    ensure(owner !== '0', 'Ownerless bullet link source is not implemented', ErrorCode.FunctionClosed)
    if (isRetiredTrialActor(c.state, owner) || currentCaptureResult(c.state, owner)) return
    if (requireSkillVisualActor(c, owner) === false) return
    ensure(positive(c.state.world?.map_id), 'Bullet link scene identity is damaged', ErrorCode.GameConfig)
    ensure(
        object(request.node) && positive(request.node.node_id),
        'Invalid bullet link node',
        ErrorCode.InvalidArgument,
    )
    const data = request.node.data
    ensure(object(data), 'Missing bullet link node data', ErrorCode.InvalidArgument)
    ensure((data.type ?? 0) === 0, 'Bullet link node model is not implemented', ErrorCode.FunctionClosed)
    const parent = bulletIdentity(c, request.bullet_uid),
        target = bulletIdentity(c, data.target_uid)
    ensure(parent !== target, 'Bullet link cannot target itself', ErrorCode.InvalidTarget)
    const scope = currentBulletSourceScope(c)
    knownOwner(c, parent, owner, scope)
    knownOwner(c, target, owner, scope)
    c.broadcast({ kind: 'map', map: c.state.world.map_id, sender: c.id }, 'SCProtoAddBulletBattleLinkNodeSync', {
        uid: owner,
        bullet_uid: parent,
        node: {
            node_id: request.node.node_id,
            data: {
                ...(data.type === undefined ? {} : { type: data.type }),
                target_uid: target,
                ...(data.pos === undefined ? {} : { pos: position(data.pos) }),
            },
        },
    })
}
