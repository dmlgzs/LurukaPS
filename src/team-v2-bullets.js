import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { u64 } from './combat-state.js'
import { currentBulletCatalogue } from './current-bullet-catalogue.js'
import { validateSharedBattleAttributes } from './shared-battle-attributes.js'
import { knownSharedConnection, sharedConnectionHash } from './team-v2-participants.js'

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    connection = (teams, id) =>
        createHash('sha256')
            .update(teams.connectionKey(id) ?? '')
            .digest('hex'),
    positive = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    guid = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value) && BigInt(value) < 1n << 64n,
    clock = (value) => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) < 1n << 64n

export function validateSharedBulletRecords(records, members) {
    ensure(records === undefined || object(records), 'Malformed shared bullets', ErrorCode.GameConfig)
    for (const [id, row] of Object.entries(records ?? {})) {
        ensure(
            guid(id) &&
                object(row) &&
                guid(row.unit_id) &&
                members.some(
                    (member) => member.id === row.owner_id && knownSharedConnection(member, row.connection_hash),
                ) &&
                /^[0-9a-f]{64}$/.test(row.create_fingerprint) &&
                typeof row.personal === 'boolean' &&
                positive(row.config_id) &&
                clock(row.create_op_time) &&
                row.create_op_time !== '0' &&
                Number.isSafeInteger(row.created_at) &&
                row.created_at > 0 &&
                (row.removed === true || (row.info?.bullet_id === id && row.info.config_id === row.config_id)),
            'Saved shared bullet identity is malformed',
            ErrorCode.GameConfig,
        )
        if (row.action_time !== undefined)
            ensure(
                clock(row.action_time) &&
                    BigInt(row.action_time) >= BigInt(row.create_op_time) &&
                    object(row.action_receipts) &&
                    Object.keys(row.action_receipts).length > 0 &&
                    Object.keys(row.action_receipts).length <= 128 &&
                    Object.entries(row.action_receipts).every(
                        ([key, value]) => /^[0-9a-f]{64}$/.test(key) && value === key,
                    ) &&
                    row.action?.unit_id === row.unit_id,
                'Saved shared bullet actions are malformed',
                ErrorCode.GameConfig,
            )
        if (row.reported_attributes !== undefined) {
            validateSharedBattleAttributes(row.reported_attributes)
            ensure(
                !row.removed && Number.isSafeInteger(row.attributes_updated_at) && row.attributes_updated_at > 0,
                'Saved shared bullet property lifetime is malformed',
                ErrorCode.GameConfig,
            )
        }
        if (row.rebound !== undefined)
            ensure(
                object(row.rebound) &&
                    ['pending', 'confirmed', 'cancelled'].includes(row.rebound.status) &&
                    row.rebound.owner === row.owner_id &&
                    row.rebound.target_id === id &&
                    guid(row.rebound.cast_id) &&
                    positive(row.rebound.skill_id) &&
                    members.some(
                        (member) =>
                            member.id === row.owner_id && knownSharedConnection(member, row.rebound.owner_connection),
                    ) &&
                    Number.isSafeInteger(row.rebound.started_at) &&
                    row.rebound.started_at > 0 &&
                    members.some(
                        (member) =>
                            member.id === row.rebound.requester &&
                            knownSharedConnection(member, row.rebound.requester_connection),
                    ) &&
                    (row.rebound.status !== 'confirmed' ||
                        ([0, 1].includes(row.rebound.result) && clock(row.rebound.confirmation_op_time))),
                'Saved shared rebound receipt is malformed',
                ErrorCode.GameConfig,
            )
    }
}
function time(ctx, request) {
    const value = u64(request.op_time)
    ensure(value !== '0', 'Missing bullet operation time')
    return BigInt(value) < BigInt(ctx.encounter.created_at) * 1000n ? null : value
}
function owned(ctx, c, id) {
    const row = ctx.encounter.bullets?.[id],
        member = ctx.run.members.find((entry) => entry.id === c.id)
    ensure(
        row &&
            row.owner_id === c.id &&
            member &&
            knownSharedConnection(member, row.connection_hash) &&
            sharedConnectionHash(member) === connection(ctx.teams, c.id),
        'Bullet is not controlled by this admitted connection',
        ErrorCode.InvalidTarget,
    )
    return row
}
export function createSharedBullets(ctx, c, request, local) {
    const authority = ctx.bulletCreator(c, request.unit_id)
    if (authority.inactive) return
    const stamp = time(ctx, request),
        rows = request.bullet_info ?? [],
        fresh = []
    ensure(rows.length <= 256, 'Too many shared bullets')
    if (!stamp) return
    const catalogue = currentBulletCatalogue(c.tables),
        ids = new Set()
    ctx.encounter.bullets ??= {}
    for (const info of rows) {
        const id = u64(info.bullet_id)
        ensure(id !== '0' && !ids.has(id), 'Missing or duplicate shared bullet identity')
        ensure(!ctx.reservedActor(id), 'Bullet identity overlaps a current scene actor', ErrorCode.InvalidTarget)
        ids.add(id)
        ensure(
            positive(info.config_id) && catalogue.has(info.config_id),
            'Bullet configuration is not in the current client assets',
            ErrorCode.GameConfig,
        )
        const fingerprint = hash([authority.id, info, stamp]),
            previous = ctx.encounter.bullets[id]
        if (previous) {
            owned(ctx, c, id)
            ensure(previous.create_fingerprint === fingerprint, 'Conflicting shared bullet creation')
            continue
        }
        ensure(
            Object.keys(ctx.encounter.bullets).length < 8192,
            'Shared bullet receipt capacity exceeded',
            ErrorCode.FunctionClosed,
        )
        ctx.encounter.bullets[id] = {
            unit_id: authority.id,
            personal: authority.personal,
            owner_id: c.id,
            connection_hash: connection(ctx.teams, c.id),
            config_id: info.config_id,
            info: structuredClone(info),
            create_op_time: stamp,
            create_fingerprint: fingerprint,
            created_at: c.now,
        }
        fresh.push(info)
    }
    if (!fresh.length) return
    const payload = { unit_id: authority.id, bullet_info: structuredClone(fresh), op_time: stamp }
    if (authority.directPersonal) local(c, payload)
    for (const member of ctx.run.members)
        if (member.id !== c.id) ctx.emit(member.id, 'CSProtoCreateBulletSync', payload)
}
export function changeSharedBullets(ctx, c, request) {
    const stamp = time(ctx, request),
        actions = request.action_info ?? [],
        fresh = []
    ensure(actions.length <= 256, 'Too many shared bullet actions')
    if (!stamp) return
    for (const raw of actions) {
        const id = u64(raw.bullet_id)
        if (!ctx.encounter.bullets?.[id]) continue // Current client also drops actions without a known create/cache.
        const row = owned(ctx, c, id)
        ensure(
            u64(raw.unit_id) === row.unit_id,
            'Bullet action owner does not match its creation',
            ErrorCode.InvalidTarget,
        )
        ensure(
            Number.isInteger(raw.action_type) && raw.action_type >= 0 && raw.action_type <= 6,
            'Unknown current bullet action',
        )
        if (row.removed || BigInt(stamp) < BigInt(row.action_time ?? row.create_op_time)) continue
        // No independent action sequence is present in this current DTO.
        // Distinct poses at the same millisecond must remain distinct events.
        const fingerprint = hash(raw),
            key = fingerprint,
            seen = row.action_time === stamp ? { ...row.action_receipts } : {}
        if (seen[key]) {
            ensure(seen[key] === fingerprint, 'Conflicting shared bullet action replay')
            continue
        }
        ensure(
            Object.keys(seen).length < 128,
            'Shared bullet actions exceed timestamp capacity',
            ErrorCode.FunctionClosed,
        )
        seen[key] = fingerprint
        row.action_time = stamp
        row.action_receipts = seen
        row.action = structuredClone(raw)
        if (raw.action_type === 3) {
            row.removed = true
            delete row.info // Keep the identity/receipts,not a dead projectile's full DTO.
            delete row.reported_attributes
            delete row.attributes_updated_at
            ctx.encounter.elements = Object.fromEntries(
                Object.entries(ctx.encounter.elements ?? {}).filter(([, effect]) => effect.tar_id !== id),
            )
        }
        fresh.push(raw)
    }
    if (!fresh.length) return
    // Preserve original-owner personal projections only. NPC actions remain
    // canonical;death of the caster does not revoke an already created bullet.
    for (const action of fresh) {
        const source = ctx.encounter.bullets[u64(action.bullet_id)]
        if (!source.personal) continue
        const projection = c.state.combat?.bullets?.[u64(action.bullet_id)]
        if (!projection) continue // The private120s metadata cache is not a projectile lifetime.
        ensure(
            projection.unit_id === source.unit_id,
            'Private bullet projection conflicts with its shared source',
            ErrorCode.GameConfig,
        )
        projection.action = structuredClone(action)
        projection.updated_at = c.now
    }
    const payload = { action_info: structuredClone(fresh), op_time: stamp }
    for (const member of ctx.run.members)
        if (member.id !== c.id) ctx.emit(member.id, 'CSProtoBulletActionChangeSync', payload)
}

function reboundFields(request) {
    const wire = {
        target_id: u64(request.target_id),
        cast_id: u64(request.cast_id),
        skill_id: request.skill_id,
        op_time: u64(request.op_time),
    }
    ensure(wire.target_id !== '0' && wire.cast_id !== '0' && positive(wire.skill_id), 'Invalid shared rebound fields')
    return wire
}
export function requestSharedRebound(ctx, c, request) {
    const wire = reboundFields(request),
        caster = ctx.creator(c, wire.cast_id),
        row = ctx.encounter.bullets?.[wire.target_id]
    ensure(
        !caster.inactive && row && !row.removed && row.owner_id !== c.id,
        'Shared rebound target is not a current remote bullet',
        ErrorCode.InvalidTarget,
    )
    ensure(
        currentBulletCatalogue(c.tables).get(row.config_id)?.canBeRebound,
        'Current bullet does not allow rebound',
        ErrorCode.InvalidTarget,
    )
    ensure(
        ctx.teams.isOnline(row.owner_id) && row.connection_hash === connection(ctx.teams, row.owner_id),
        'Shared bullet owner connection changed',
        ErrorCode.PlayerNotOnline,
    )
    if (row.rebound) {
        if (
            row.rebound.requester !== c.id ||
            row.rebound.cast_id !== wire.cast_id ||
            row.rebound.skill_id !== wire.skill_id
        )
            ctx.emit(c.id, 'SCReboundBulletNtfRsp', { ...wire, result: 0 })
        return // A duplicate does not cancel its still pending first request.
    }
    row.rebound = {
        ...wire,
        requester: c.id,
        owner: row.owner_id,
        owner_connection: row.connection_hash,
        requester_connection: connection(ctx.teams, c.id),
        started_at: c.now,
        status: 'pending',
    }
    ctx.emit(row.owner_id, 'SCReboundBulletRsp', wire)
}
export function confirmSharedRebound(ctx, c, request) {
    const wire = reboundFields(request),
        row = owned(ctx, c, wire.target_id),
        pending = row.rebound
    ensure(
        pending &&
            pending.owner_connection === connection(ctx.teams, c.id) &&
            pending.cast_id === wire.cast_id &&
            pending.skill_id === wire.skill_id,
        'Shared rebound confirmation has no matching request',
        ErrorCode.InvalidTarget,
    )
    ensure(request.result === 0 || request.result === 1, 'Invalid shared rebound result')
    if (pending.status === 'confirmed') {
        ensure(pending.result === request.result, 'Conflicting shared rebound result', ErrorCode.InvalidTarget)
        return
    }
    if (pending.status !== 'pending') return
    ensure(c.now - pending.started_at <= 120, 'Shared rebound confirmation expired', ErrorCode.InvalidTarget)
    if (
        !ctx.teams.isOnline(pending.requester) ||
        pending.requester_connection !== connection(ctx.teams, pending.requester)
    ) {
        pending.status = 'cancelled'
        return
    }
    const caster = ctx.store.read(pending.requester, (state) =>
        ctx.creator(
            { ...c, id: pending.requester, state, combatSessionId: ctx.teams.connectionKey(pending.requester) },
            pending.cast_id,
        ),
    )
    if (caster.inactive) {
        pending.status = 'cancelled'
        return
    }
    pending.status = 'confirmed'
    pending.result = request.result
    pending.confirmation_op_time = wire.op_time
    pending.finished_at = c.now
    if (request.result === 1) row.rebounded = true
    ctx.emit(pending.requester, 'SCReboundBulletNtfRsp', { ...wire, result: request.result })
}
