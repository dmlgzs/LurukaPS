import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { u64 } from './combat-state.js'

const catalogues = new WeakMap(),
    positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    uid = (value) => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) < 1n << 64n

export function sharedSkillProgram(tables, kind, request) {
    const id = kind === 'start' ? request.skill?.skill_id : Number(u64(request.skill_id))
    ensure(positive(id), 'Invalid shared skill program')
    let known = catalogues.get(tables)
    if (!known) {
        known = new Set([
            ...tables.get('skill').map((row) => row.id),
            ...tables.get('skill_level').map((row) => row.skillId),
        ])
        catalogues.set(tables, known)
    }
    ensure(known.has(id), 'Unknown shared skill program')
    return id
}

export function validateSharedSkillRecord(value, actor, members) {
    ensure(
        object(value) &&
            members.some((member) => member.id === value.controller_id) &&
            uid(value.at) &&
            object(value.seen) &&
            Object.keys(value.seen).length > 0 &&
            Object.keys(value.seen).length <= 128 &&
            Object.entries(value.seen).every(
                ([key, fingerprint]) => /^[0-9a-f]{64}$/.test(key) && /^[0-9a-f]{64}$/.test(fingerprint),
            ),
        'Saved shared skill receipts are malformed',
        ErrorCode.GameConfig,
    )
    if (value.active !== undefined)
        ensure(
            object(value.active) &&
                value.active.unit_id === actor &&
                positive(value.active.skill?.skill_id) &&
                uid(value.active.op_time) &&
                BigInt(value.active.op_time) <= BigInt(value.at) &&
                uid(value.active.battle_index),
            'Saved shared active skill is malformed',
            ErrorCode.GameConfig,
        )
}

// One actor's ordered current-connection stream. Keep all receipts at the
// latest millisecond;older packets cannot rewind the active cast. This is not
// a claim of cross-reconnect delivery or full authored skill admission.
export function reduceSharedSkillSync(prior, controller, kind, request, skillId) {
    const time = u64(request.op_time),
        index = u64(kind === 'start' ? request.verify_info?.battle_index : request.verify_info?.related_index),
        payload = {
            unit_id: u64(request.unit_id),
            ...(kind === 'start' ? { skill: structuredClone(request.skill) } : { skill_id: skillId }),
            op_time: time,
        }
    ensure(time !== '0', 'Missing shared skill operation time')
    if (request.verify_info?.op_time !== undefined)
        ensure(u64(request.verify_info.op_time) === time, 'Shared skill verification clock does not match')
    if (prior) {
        ensure(prior.controller_id === controller, 'Shared skill execution owner changed', ErrorCode.TeamTargetChanged)
        if (BigInt(time) < BigInt(prior.at)) return null
        if (
            kind === 'stop' &&
            prior.active &&
            (prior.active.skill.skill_id !== skillId ||
                (index !== '0' && prior.active.battle_index !== '0' && index !== prior.active.battle_index))
        )
            return null
    }
    const key = hash([kind, skillId, index, kind === 'start' ? (request.skill.index ?? 0) : 0]),
        fingerprint = hash([payload, request.verify_info ?? null]),
        seen = prior?.at === time ? { ...prior.seen } : {}
    if (seen[key]) {
        ensure(seen[key] === fingerprint, 'Conflicting shared skill replay')
        return null
    }
    ensure(
        Object.keys(seen).length < 128,
        'Shared skill events exceed one timestamp capacity',
        ErrorCode.FunctionClosed,
    )
    seen[key] = fingerprint
    const next = { ...prior, controller_id: controller, at: time, seen }
    if (kind === 'start') next.active = { ...payload, battle_index: index }
    else delete next.active
    return { next, payload }
}
