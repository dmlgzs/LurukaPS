import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { u64 } from '../combat-state.js'

// 11235 CoopSkillReq: cooperative skill execution request.
//
// The request has no response in protocol.json and the server keeps no
// cooperative-skill arbitration model: TeamV2 shared skills are handled by
// team-v2-skill-sync.js through their own messages, and no table defines ban
// slots, control types or a pass threshold. Broadcasting 11236 with a guessed
// success flag would claim an admission the server never proved. The handler
// therefore validates every field against the live battle entities and does
// nothing else (validated no-op); peers keep receiving only the skills that
// the server actually arbitrates.
const MAX_UNITS = 8
const MAX_CONTROL_TYPES = 32

function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}

export function registerCoopSkill(on) {
    on('CoopSkillReq', (c, r) => {
        const unit = u64(r.unit_id),
            target = u64(r.target_id)
        ensure(unit !== '0', 'Invalid coop skill unit')
        const entities = c.state.combat?.entities
        ensure(entities && typeof entities === 'object', 'No active battle', ErrorCode.InvalidBattle)
        ensure(entities[unit], 'Coop skill unit is not in battle', ErrorCode.InvalidTarget)
        if (target !== '0') ensure(entities[target], 'Coop skill target is not in battle', ErrorCode.InvalidTarget)
        const participants = r.participant_units ?? []
        ensure(Array.isArray(participants) && participants.length <= MAX_UNITS, 'Too many coop skill units')
        for (const participant of participants) {
            ensure(participant && typeof participant === 'object', 'Invalid coop skill unit entry')
            const id = u64(participant.unit_id)
            ensure(id !== '0' && entities[id], 'Coop skill participant is not in battle', ErrorCode.InvalidTarget)
            uint(participant.skill_id ?? 0, 'coop skill id')
            ensure((participant.skill_id ?? 0) > 0, 'Invalid coop skill id')
        }
        const minSlot = uint(r.ban_slot_min ?? 0, 'coop ban slot min'),
            maxSlot = uint(r.ban_slot_max ?? 0, 'coop ban slot max')
        ensure(minSlot <= maxSlot, 'Invalid coop ban slot range')
        const controlTypes = r.control_types ?? []
        ensure(Array.isArray(controlTypes) && controlTypes.length <= MAX_CONTROL_TYPES, 'Too many coop control types')
        controlTypes.forEach((value) => uint(value, 'coop control type'))
        u64(r.min_pass)
    })
}
