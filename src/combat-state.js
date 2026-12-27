import { ensure } from './handlers/common.js'
import { copyData } from './plain-data.js'
import { ErrorCode } from './error-codes.js'
import { requestStateWrite } from './request-writes.js'
export const maxBattleReportRows = 1024
const MAX_U64 = (1n << 64n) - 1n
const MAX_U64_TEXT = MAX_U64.toString()
export function u64(value) {
    const s = String(value ?? '0')
    // Wire longs are already decimal strings. Equal-width digit strings
    // compare exactly, including IDs beyond Number.MAX_SAFE_INTEGER.
    const id = s.length > 1 && s[0] === '0' ? s.replace(/^0+(?=\d)/, '') : s
    ensure(/^\d+$/.test(id) && (id.length < 20 || (id.length === 20 && id <= MAX_U64_TEXT)), 'Invalid uint64')
    return id
}
// BattleVerifyInfo.source_id is int64, unlike its unsigned sequence IDs.
export function i64(value) {
    const s = String(value ?? '0')
    ensure(
        /^-?\d+$/.test(s) &&
            (typeof value !== 'number' || Number.isSafeInteger(value)) &&
            BigInt(s) >= -(1n << 63n) &&
            BigInt(s) < 1n << 63n,
        'Invalid int64',
    )
    return BigInt(s).toString()
}
// Request-side inverse of current1.0 BattleService.Add*/SendBattleInfoDatas
// (IL06000694..06000697); IDs and request-relative timestamps are distinct.
export function expandBattleReport(request, consumeDecoded = false) {
    const dictionary = request.uint64_dic ?? [],
        rows = request.battle_info ?? []
    ensure(dictionary.length <= 4096 && rows.length <= maxBattleReportRows, 'Battle report exceeds limits')
    // The wire reader only produces canonical uint64 text. Shared and
    // caller-built reports are still checked value by value.
    const text = consumeDecoded ? (value) => value ?? '0' : u64
    const ids = consumeDecoded ? dictionary : dictionary.map(u64),
        baseText = text(request.base_time),
        base = BigInt(baseText)
    const lookup = (value, small = false) => {
        // Only packet-local indices (at most 4096) can pass this bound.
        const index = Number(text(value))
        ensure(index <= ids.length, 'Battle dictionary index outside packet')
        const id = index === 0 ? '0' : ids[index - 1]
        // Nine digits always fit the unsigned low half.
        return small ? (id.length < 10 ? Number(id) : Number(BigInt(id) & 0xffffffffn)) : id
    }
    // Most rows happen at the report's own time.
    const absolute = (value) => {
        const offset = text(value)
        return offset === '0' ? baseText : BigInt.asUintN(64, base - BigInt(offset)).toString()
    }
    const verify = (v) => {
        if (!v) return
        if (v.related_index !== undefined) v.related_index = lookup(v.related_index)
        v.op_time = absolute(v.op_time)
    }
    return rows.map((raw) => {
        // A fresh wire decode owns each row. Keep compressed Hurt fields for
        // the ACK and retain full isolation for shared or caller-built input.
        const row = consumeDecoded && !raw.hurt_info ? raw : copyData(raw)
        ensure(
            [row.hurt_info, row.element_info, row.attr_change].filter(Boolean).length === 1,
            'Battle row must contain exactly one event',
        )
        if (row.hurt_info) {
            const h = row.hurt_info
            h.from_id = lookup(h.from_id)
            h.tar_id = lookup(h.tar_id)
            if (h.skill_id !== undefined) h.skill_id = lookup(h.skill_id, true)
            if (h.element_uniqueId !== undefined) h.element_uniqueId = lookup(h.element_uniqueId)
            verify(h.verify_info)
        }
        if (row.element_info) {
            const e = row.element_info
            e.tar_id = lookup(e.tar_id)
            e.uniqueId = lookup(e.uniqueId)
            if (e.parentUniqueId !== undefined) e.parentUniqueId = lookup(e.parentUniqueId)
            verify(e.verify_info)
            const b = e.buff
            if (b) {
                for (const k of ['attacker_id', 'executor_id', 'source_id', 'creator_id'])
                    if (b[k] !== undefined) b[k] = lookup(b[k])
                if ([1, 7, 10].includes(e.op) && b.cfg_id !== undefined) b.cfg_id = lookup(b.cfg_id, true)
                if ([1, 7].includes(e.op)) b.begin_time = absolute(b.begin_time)
                for (const entry of b.entrys ?? [])
                    if ([3, 4].includes(entry.key))
                        entry.ui64_dic_values = (entry.ui64_dic_values ?? []).map((x) => lookup(x))
            }
        }
        // AddAttrChangeInfo does not dictionary-compress uuid or values.
        if (row.attr_change) row.attr_change.uuid = u64(row.attr_change.uuid)
        return row
    })
}
export function combatState(state, now) {
    const previous = state.combat
    const readHighWater = (value) => {
        ensure(
            typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) <= MAX_U64,
            'Invalid combat report time high-water mark',
            ErrorCode.GameConfig,
        )
        return BigInt(value)
    }
    // Older saves kept the accepted clock only inside the disposable combat
    // context. Migrate that known value without inventing a spawn timestamp.
    if (state.combatReportHighWaterMs === undefined && previous?.last_base_time !== undefined) {
        readHighWater(previous.last_base_time)
        state.combatReportHighWaterMs = previous.last_base_time
    }
    const highWater =
        state.combatReportHighWaterMs === undefined ? undefined : readHighWater(state.combatReportHighWaterMs)
    const freshRuntime = !previous || previous.map_id !== state.world.map_id
    const allocateRuntime = () => {
        const floor =
            Number.isSafeInteger(previous?.runtimeEpoch) && previous.runtimeEpoch > 0 ? previous.runtimeEpoch + 1 : 1
        const next = state.nextCombatRuntimeEpoch ?? floor
        ensure(
            Number.isSafeInteger(next) && next >= floor && next <= 0xffffffff,
            'Invalid or exhausted combat runtime epoch',
            ErrorCode.GameConfig,
        )
        state.nextCombatRuntimeEpoch = next + 1
        return next
    }
    if (freshRuntime)
        state.combat = {
            map_id: state.world.map_id,
            runtimeEpoch: allocateRuntime(),
            skills: {},
            bullets: {},
            elements: {},
            entities: {},
            report_count: 0,
        }
    const battle = state.combat
    if (battle.runtimeEpoch === undefined) battle.runtimeEpoch = allocateRuntime()
    ensure(
        Number.isSafeInteger(battle.runtimeEpoch) && battle.runtimeEpoch > 0 && battle.runtimeEpoch <= 0xffffffff,
        'Invalid combat runtime epoch',
        ErrorCode.GameConfig,
    )
    if (state.nextCombatRuntimeEpoch === undefined) state.nextCombatRuntimeEpoch = battle.runtimeEpoch + 1
    ensure(
        Number.isSafeInteger(state.nextCombatRuntimeEpoch) && state.nextCombatRuntimeEpoch > battle.runtimeEpoch,
        'Combat runtime allocator would reuse an epoch',
        ErrorCode.GameConfig,
    )
    if (battle.runtimeActivatedAtMs === undefined) {
        const transition = state.world.scene_transition
        const admitted =
            transition?.to_map_id === state.world.map_id
                ? transition.started_at
                : state.world.client_loaded === true
                  ? state.world.loaded_at
                  : undefined
        // Only a recorded authoritative entry provides a time barrier. First
        // observation itself is not evidence of when the monster was spawned.
        let barrier = Number.isSafeInteger(admitted) && admitted > 0 ? BigInt(admitted) * 1000n : 0n
        // Capture this once at genuine runtime creation. Reading the moving
        // high-water on every first group observation would reject valid
        // same-millisecond reports for other groups in the same runtime.
        if (freshRuntime && highWater !== undefined && highWater >= barrier) barrier = highWater + 1n
        ensure(barrier <= MAX_U64, 'Combat runtime timestamp exhausted', ErrorCode.GameConfig)
        battle.runtimeActivatedAtMs = barrier.toString()
    }
    let pruned = false
    for (const [id, b] of Object.entries(battle.bullets))
        if (now - b.updated_at > 120) {
            delete battle.bullets[id]
            pruned = true
        }
    if (pruned) requestStateWrite(state, 'combat.bullets')
    return battle
}
export function boundedSet(map, id, value, limit) {
    if (!Object.hasOwn(map, id)) {
        const keys = Object.keys(map)
        if (keys.length >= limit) delete map[keys[0]]
    }
    map[id] = value
}
