import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { u64, i64 } from './combat-state.js'
import { requirePetModel } from './pet-model-eligibility.js'
import { sharedSkillProgram } from './team-v2-skill-sync.js'
import { currentOwnedParentProperties } from './current-owned-properties.js'
import { knownSharedConnection, sharedConnectionHash } from './team-v2-participants.js'
import { mergeSharedBattleAttributes, validateSharedBattleAttributes } from './shared-battle-attributes.js'
import {
    initialSpawnVitals,
    validateSpawnVitals,
    initialSpawnForceModes,
    spawnAttributesForWire,
    cloneIndependentSpawnProperties,
} from './current-spawn-vitals.js'

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    guid = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value) && BigInt(value) < 1n << 64n

function normalizeInfo(tables, input) {
    ensure(object(input) && [1, 2, 3, 4, 5].includes(input.summon_type), 'Invalid shared summon type')
    const info = {
        ...structuredClone(input),
        config_id: input.config_id ?? 0,
        attrButeInfos: input.attrButeInfos ?? [],
    }
    ensure(uint(info.config_id) && uint(info.lv ?? 0), 'Invalid shared summon configuration or level')
    if ([1, 5].includes(info.summon_type)) {
        const enemy = tables.find('enemy', info.config_id)
        ensure(enemy, 'Shared summon enemy configuration is unavailable', ErrorCode.NoEnemyConf)
        ensure(tables.find('unit', enemy.unitId), 'Shared summon unit definition is unavailable', ErrorCode.GameConfig)
    } else if (info.summon_type === 2) {
        ensure(
            tables.find('battlefield_item', info.config_id),
            'Shared summon item configuration is unavailable',
            ErrorCode.GameConfig,
        )
    } else if (info.summon_type === 4) requirePetModel(tables, { config_id: info.config_id })
    // RemoteIndependent0600df4b initializes from owner+skillId and does not
    // consume configId. Do not turn that opaque field into a unit-table gate.
    if (info.summon_type === 3 || info.skill_id)
        sharedSkillProgram(tables, 'start', { skill: { skill_id: info.skill_id } })
    if (info.skill_track_id !== undefined) info.skill_track_id = i64(info.skill_track_id)
    validateSharedBattleAttributes(info.attrButeInfos, ErrorCode.InvalidArgument)
    return info
}
export function validateSharedSummons(records, requests, members) {
    ensure(records === undefined || object(records), 'Malformed shared summon collection', ErrorCode.GameConfig)
    ensure(
        requests === undefined || object(requests),
        'Malformed shared summon request collection',
        ErrorCode.GameConfig,
    )
    for (const [id, row] of Object.entries(records ?? {})) {
        ensure(
            guid(id) &&
                BigInt(id) >> 56n === 17n &&
                object(row) &&
                row.unit_id === id &&
                guid(row.parent_id) &&
                members.some(
                    (member) => member.id === row.owner_id && knownSharedConnection(member, row.connection_hash),
                ) &&
                typeof row.personal === 'boolean' &&
                /^[0-9a-f]{64}$/.test(row.fingerprint) &&
                guid(row.battle_index) &&
                uint(row.created_at) &&
                row.created_at > 0 &&
                [1, 2, 3, 4, 5].includes(row.summon_type) &&
                uint(row.config_id) &&
                typeof row.op_time === 'string' &&
                /^[1-9]\d*$/.test(row.op_time) &&
                BigInt(row.op_time) < 1n << 64n &&
                requests?.[row.request_key]?.unit_id === id &&
                requests[row.request_key].fingerprint === row.fingerprint &&
                (row.removed === true ||
                    (row.info?.unit_id === id &&
                        row.info.config_id === row.config_id &&
                        row.info.summon_type === row.summon_type)),
            'Saved shared summon identity is malformed',
            ErrorCode.GameConfig,
        )
        if (row.reported_attributes !== undefined) validateSharedBattleAttributes(row.reported_attributes)
        validateSpawnVitals(row.vitals)
        if (row.vitals?.source === 'current-parent-property-clone')
            ensure(
                row.summon_type === 3 && row.vitals.parent_id === row.parent_id,
                'Saved independent property clone has a different parent',
                ErrorCode.GameConfig,
            )
        if (row.vitals && typeof row.property_force_modes?.[5] === 'boolean')
            ensure(
                row.vitals.force_active === row.property_force_modes[5],
                'Saved HP force state conflicts with its property snapshot',
                ErrorCode.GameConfig,
            )
        if (row.property_force_modes !== undefined)
            ensure(
                object(row.property_force_modes) &&
                    Object.entries(row.property_force_modes).every(
                        ([key, value]) => /^\d+$/.test(key) && typeof value === 'boolean',
                    ),
                'Saved spawned property force flags are malformed',
                ErrorCode.GameConfig,
            )
    }
    for (const [key, receipt] of Object.entries(requests ?? {}))
        ensure(
            /^[1-9]\d*:[1-9]\d*$/.test(key) &&
                object(receipt) &&
                records?.[receipt.unit_id]?.request_key === key &&
                records[receipt.unit_id].fingerprint === receipt.fingerprint &&
                String(records[receipt.unit_id].owner_id) === key.split(':')[0] &&
                records[receipt.unit_id].battle_index === key.split(':')[1],
            'Saved shared summon request is detached',
            ErrorCode.GameConfig,
        )
}

export function sharedSummonAppearance(record, now) {
    ensure(!record.removed && record.info, 'Removed shared summon cannot appear', ErrorCode.GameConfig)
    const info = record.info,
        duration = BigInt(now) * 1000n - BigInt(record.op_time)
    return {
        agent_uid: record.unit_id,
        agent_type: 7,
        lv: info.lv ?? 0,
        is_client_create: record.summon_type === 3,
        // A runtime summon is not a placed worldmap row. Current Map lookup
        // has no unit0;the actual constructor consumes cli_battle_data first.
        obj: {
            obj_id: 0,
            obj_type: 17,
            obj_data: [
                {
                    obj_index: 0,
                    cli_battle_data: {
                        unit_id: record.unit_id,
                        attr_infos: spawnAttributesForWire(record),
                        summon_base_data: {
                            top_unit_id: record.parent_id,
                            config_id: record.config_id,
                            summon_type: record.summon_type,
                            skill_id: info.skill_id ?? 0,
                            skill_track_id: info.skill_track_id ?? '0',
                            element_id: info.element_id ?? 0,
                            skill_start_frame: info.skill_start_frame ?? 0,
                            battle_index: record.battle_index,
                            alive_duration_time: String(duration > 0n ? duration : 0n),
                        },
                        fobj_base_data: {
                            ...(record.vitals && record.vitals.hp > 0 ? { hp: record.vitals.hp } : {}),
                            move_info: {
                                pos: { x: info.pos_x ?? 0, y: info.pos_y ?? 0, z: info.pos_z ?? 0 },
                                dir_x: info.dir_x ?? 0,
                                dir_y: info.dir_y ?? 0,
                                dir_z: info.dir_z ?? 0,
                            },
                        }, // Unknown HP/SP remain absent;current receiver checks presence bits.
                    },
                },
            ],
        },
    }
}
function publish(ctx, c, record) {
    // Ack first establishes local control and completes/pre-clears the owner
    // request. The following owner batch consumes its success entry;
    // peers never receive either this ack or the single-world11149 grant.
    ctx.emit(c.id, 'SCProtoCreateSummon', {
        unit_id: record.removed || record.vitals?.alive_state === 1 ? '0' : record.unit_id,
        battle_index: record.battle_index,
    })
    if (!record.removed && record.vitals?.alive_state !== 1)
        for (const member of ctx.run.members)
            if (member.id === c.id)
                ctx.emit(member.id, 'SCProtoNormalWorldBatchObjAppearSync', {
                    obj: [sharedSummonAppearance(record, c.now)],
                })
            else ctx.emit(member.id, 'SCProtoObjAppearNtf', sharedSummonAppearance(record, c.now))
}
export function createSharedSummon(ctx, c, request) {
    const authority = ctx.spawnCreator(c, request.unit_id)
    ensure(!authority.inactive, 'Shared summon creator is no longer admitted', ErrorCode.InvalidTarget)
    const info = normalizeInfo(c.tables, request.summon_info),
        index = u64(request.verify_info?.battle_index),
        stamp = u64(request.op_time)
    ensure(index !== '0' && stamp !== '0', 'Missing shared summon index or time')
    if (BigInt(stamp) < BigInt(ctx.encounter.created_at) * 1000n) return
    const requestKey = `${c.id}:${index}`,
        fingerprint = hash([
            authority.id,
            info,
            stamp,
            request.owner_unit_id ?? '0',
            request.cli_ctr_data ?? null,
            request.verify_info,
        ]),
        previous = ctx.encounter.summon_requests?.[requestKey]
    if (previous) {
        ensure(previous.fingerprint === fingerprint, 'Shared summon index was reused with different data')
        const record = ctx.encounter.summons[previous.unit_id]
        publish(ctx, c, record)
        return
    }
    ctx.encounter.summons ??= {}
    ctx.encounter.summon_requests ??= {}
    ensure(
        Object.values(ctx.encounter.summons).filter((row) => !row.removed && row.vitals?.alive_state !== 1).length <
            256,
        'Too many active shared summons',
        ErrorCode.FunctionClosed,
    )
    ensure(
        Object.keys(ctx.encounter.summon_requests).length < 8192,
        'Shared summon receipt capacity exceeded',
        ErrorCode.FunctionClosed,
    )
    let id = u64(info.unit_id)
    if (info.summon_type === 3) {
        const uid = BigInt(id),
            sequence = (uid >> 32n) & 0xffffffn
        ensure(
            id !== '0' &&
                uid >> 56n === 17n &&
                (uid & 0xffffffffn) === BigInt(c.id) &&
                sequence > 0n &&
                sequence < 0x7fffffn,
            'Independent summon identity is not from this client namespace',
            ErrorCode.InvalidTarget,
        )
    } else {
        ensure(id === '0', 'Unexpected client identity for this shared summon')
        const saved = c.state.nextSummonSequence === undefined ? '0' : c.state.nextSummonSequence
        ensure(
            /^(0|[1-9]\d*)$/.test(String(saved)) && BigInt(saved) < 0x800000n,
            'Saved summon identity sequence is malformed',
            ErrorCode.GameConfig,
        )
        const sequence = BigInt(saved) + 1n
        ensure(sequence < 0x800000n, 'Shared summon identity range exhausted', ErrorCode.GameConfig)
        id = ((17n << 56n) | ((0x800000n + sequence) << 32n) | BigInt(c.id)).toString()
        c.state.nextSummonSequence = sequence.toString()
    }
    ensure(!ctx.encounter.summons[id], 'Shared summon identity is already used')
    ensure(!ctx.encounter.bullets?.[id], 'Summon identity overlaps a registered bullet', ErrorCode.InvalidTarget)
    const record = {
        unit_id: id,
        parent_id: authority.id,
        owner_id: c.id,
        connection_hash: sharedConnectionHash(ctx.run.members.find((member) => member.id === c.id)),
        personal: authority.personal,
        battle_index: index,
        request_key: requestKey,
        fingerprint,
        config_id: info.config_id,
        summon_type: info.summon_type,
        info: { ...info, unit_id: id },
        reported_attributes: mergeSharedBattleAttributes(c.tables, [], info.attrButeInfos),
        op_time: stamp,
        created_at: c.now,
        // Preserve unconsumed fields as evidence,not authority or invented TTL.
        cli_ctr_data: structuredClone(request.cli_ctr_data ?? {}),
        owner_unit_id: u64(request.owner_unit_id),
    }
    record.property_force_modes = initialSpawnForceModes(c.tables, info, record.reported_attributes)
    const vitals = initialSpawnVitals(c.tables, info, record.reported_attributes, record.property_force_modes)
    if (vitals) record.vitals = vitals
    if (info.summon_type === 3) {
        const parent =
                authority.directPersonal && ctx.encounter.owned_property_version === 1
                    ? currentOwnedParentProperties(
                          c.tables,
                          c.state,
                          authority.id,
                          ctx.encounter.owned_properties?.[authority.id]?.reported_attributes,
                      )
                    : ctx.encounter.summons[authority.id],
            inherited = cloneIndependentSpawnProperties(c.tables, parent)
        if (inherited) Object.assign(record, inherited)
    }
    ctx.encounter.summons[id] = record
    ctx.encounter.summon_requests[requestKey] = { unit_id: id, fingerprint }
    publish(ctx, c, record)
}
export function removeSharedSummon(ctx, c, request) {
    const id = u64(request.unit_id),
        record = ctx.encounter.summons?.[id]
    if (!record) return null
    ensure(
        record.owner_id === c.id &&
            knownSharedConnection(
                ctx.run.members.find((member) => member.id === c.id),
                record.connection_hash,
            ),
        'Shared summon removal is not from its controller',
        ErrorCode.InvalidTarget,
    )
    if (record.removed) return null
    record.removed = true
    record.removed_at = c.now
    delete record.info
    delete record.reported_attributes
    ctx.encounter.elements = Object.fromEntries(
        Object.entries(ctx.encounter.elements ?? {}).filter(([, value]) => value.tar_id !== id),
    )
    if (ctx.encounter.skill_sync?.[id]) delete ctx.encounter.skill_sync[id].active
    for (const member of ctx.run.members) {
        ctx.emit(member.id, 'CSProtoRemoveSummonSync', {
            unit_id: id,
            op: request.op ?? 0,
            op_time: u64(request.op_time),
        })
        ctx.emit(member.id, 'SCProtoObjDisappearNtf', { agent_uid: id, is_client_create: record.summon_type === 3 })
    }
    return id
}
