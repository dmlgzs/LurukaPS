import { createHash } from 'node:crypto'
import policy from '../configs/hero-food-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure, syncPlayer } from './handlers/common.js'
import { spend } from './inventory.js'
import { allocateWorldBuffGuid } from './world-buff-identities.js'
import { personalBuffFrames } from './medicine-state.js'
import { recordManualFoodUse } from './manual-food-progress.js'
import { readDraftField } from './dirty-rows.js'
import { immutableObservation } from './immutable-observation.js'

const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const scope = (key) => createHash('sha256').update(String(key)).digest('hex')
function requirePolicy() {
    ensure(policy.version === 1 && policy.enabled && policy.approved, 'Hero food is disabled', ErrorCode.FunctionClosed)
    ensure(
        policy.clock === 'accepted-server-pause-and-offline-stop' &&
            policy.replacement === 'last-successful-same-group-reset-duration' &&
            policy.quantity === 'one-portion' &&
            uint(policy.checkpointSeconds) &&
            policy.checkpointSeconds > 0,
        'Hero food policy model is unsupported',
        ErrorCode.FunctionClosed,
    )
}
// A closed meal still reserves its GUID. Only reuse the result of
// validating a deeply immutable ledger, never a time or expiry decision.
const validatedFood = immutableObservation()
function ledger(state) {
    const value = readDraftField(state, 'heroFood')
    if (value === undefined) return null
    return validatedFood(value, [value], () => validateLedger(value))
}
export function hasActiveHeroFood(state) {
    const value = ledger(state)
    return !!value && Object.keys(value.active).length > 0
}
function validateLedger(value) {
    ensure(
        object(value) && value.version === 1 && object(value.issued) && object(value.active) && object(value.clock),
        'Malformed hero food ledger',
        ErrorCode.GameConfig,
    )
    ensure(
        typeof value.clock.online === 'boolean' &&
            typeof value.clock.paused === 'boolean' &&
            uint(value.clock.at) &&
            /^[0-9a-f]{64}$/.test(value.clock.session),
        'Malformed hero food clock',
        ErrorCode.GameConfig,
    )
    for (const [id, row] of Object.entries(value.issued)) {
        ensure(
            /^[1-9]\d*$/.test(id) &&
                uint(Number(id)) &&
                object(row) &&
                row.guid === Number(id) &&
                uint(row.itemId) &&
                row.itemId > 0 &&
                uint(row.buffId) &&
                row.buffId > 0 &&
                uint(row.element) &&
                row.element > 0 &&
                uint(row.group) &&
                row.group > 0 &&
                uint(row.acceptedAt) &&
                Number.isFinite(row.remaining) &&
                row.remaining >= 0 &&
                uint(row.duration) &&
                row.duration > 0 &&
                row.remaining <= row.duration &&
                ['active', 'expired', 'replaced'].includes(row.status),
            'Malformed hero food source',
            ErrorCode.GameConfig,
        )
    }
    for (const [group, guid] of Object.entries(value.active))
        ensure(
            value.issued[guid]?.status === 'active' && String(value.issued[guid].group) === group,
            'Malformed active hero food source',
            ErrorCode.GameConfig,
        )
    return value
}
function draft(state, now, key, previous = ledger(state)) {
    state.heroFood = previous
        ? { ...previous, clock: { ...previous.clock }, active: { ...previous.active }, issued: { ...previous.issued } }
        : {
              version: 1,
              active: {},
              issued: {},
              clock: {
                  at: now,
                  paused: state.heroFoodPause?.session === scope(key) && state.heroFoodPause.paused === true,
                  online: true,
                  session: scope(key),
              },
          }
    return state.heroFood
}
export function compileHeroFoodDefinition(tables, itemId) {
    const item = tables.find('common_item', itemId),
        food = tables.find('food', itemId)
    ensure(item, 'Food item does not exist', ErrorCode.ItemCannotFound)
    ensure(item.type === 355 && item.useType === 8, 'Item is not a manual food', ErrorCode.ItemIsNotFood)
    ensure(food, 'Food configuration does not exist', ErrorCode.FoodConfNotExist)
    const buff = tables.find('world_buff', food.buffId)
    ensure(
        buff && uint(buff.buffElementId) && buff.buffElementId > 0 && uint(buff.group) && buff.group > 0,
        'Hero food world effect definition is missing',
        ErrorCode.GameConfig,
    )
    ensure(
        food.foodCharge === '' &&
            food.charge === 0 &&
            food.endurance === 0 &&
            buff.condition === '' &&
            buff.duration_type === 1 &&
            uint(buff.duration) &&
            buff.duration > 0 &&
            buff.priority === 1 &&
            buff.buffStrength === 0,
        'Hero food extra-effect, clock or priority model is unsupported',
        ErrorCode.FunctionClosed,
    )
    return { item, food, buff }
}
function protectExternal(state, element) {
    ensure(
        state.personalBuffSources === undefined || object(state.personalBuffSources),
        'Malformed personal WorldBuff registry',
        ErrorCode.GameConfig,
    )
    const known = [...Object.values(state.personalBuffSources ?? {}), ...Object.values(state.medicine?.issued ?? {})]
    ensure(
        known.every((row) => object(row) && uint(row.elementConfigId) && row.elementConfigId > 0),
        'Malformed known non-food WorldBuff source',
        ErrorCode.GameConfig,
    )
    ensure(
        !known.some((row) => row.elementConfigId === element),
        'Hero food element is occupied by a known non-food source',
        ErrorCode.TargetBusy,
    )
}
function emit(c, payload) {
    for (const guid of payload.del_buffs ?? []) {
        const row = c.state.heroFood?.issued?.[guid]
        ensure(
            row && !c.state.personalBuffSources?.[guid] && !c.state.medicine?.issued?.[guid],
            'Food cleanup identity is occupied by a non-food source',
            ErrorCode.TargetBusy,
        )
        protectExternal(c.state, row.element)
    }
    for (const frame of personalBuffFrames(payload)) (c.pushBefore ?? c.push)?.('CSProtoWorldBuffSync', frame)
}
function info(row) {
    return {
        guid: row.guid,
        buff_id: row.buffId,
        target_id: '0',
        add_time: row.acceptedAt,
        last_time: Math.ceil(row.remaining),
        trigger_time: row.acceptedAt,
    }
}
// Aiming queries cannot advance the food clock or clone its whole history.
// Inspect only currently active sources, projecting elapsed accepted time.
export function activeHeroFoodElements(c) {
    const value = readDraftField(c.state, 'heroFood'),
        result = new Set()
    if (!value) return result
    ensure(
        value.version === 1 && object(value.active) && object(value.issued) && object(value.clock),
        'Malformed active food sources',
        ErrorCode.GameConfig,
    )
    const clock = value.clock
    ensure(
        typeof clock.online === 'boolean' &&
            typeof clock.paused === 'boolean' &&
            uint(clock.at) &&
            uint(c.now) &&
            c.now >= clock.at,
        'Invalid food query clock',
        ErrorCode.GameConfig,
    )
    if (!clock.online || clock.session !== scope(c.combatSessionId)) return result
    const elapsed = clock.paused ? 0 : c.now - clock.at
    for (const [group, guid] of Object.entries(value.active)) {
        const row = value.issued[guid]
        ensure(
            row?.status === 'active' &&
                String(row.group) === group &&
                Number.isFinite(row.remaining) &&
                uint(row.element),
            'Invalid active food source',
            ErrorCode.GameConfig,
        )
        if (row.remaining > elapsed) result.add(row.element)
    }
    return result
}
export function settleHeroFood(c) {
    const previous = ledger(c.state)
    if (
        !previous ||
        !Object.keys(previous.active).length ||
        !previous.clock.online ||
        previous.clock.session !== scope(c.combatSessionId)
    )
        return false
    ensure(uint(c.now) && c.now >= previous.clock.at, 'Hero food server clock regressed', ErrorCode.GameConfig)
    if (c.now === previous.clock.at) return false
    const value = draft(c.state, c.now, c.combatSessionId, previous),
        elapsed = value.clock.paused ? 0 : c.now - value.clock.at,
        deletes = []
    value.clock.at = c.now
    for (const [group, guid] of Object.entries(value.active)) {
        const row = value.issued[guid],
            remaining = Math.max(0, row.remaining - elapsed)
        if (!remaining) protectExternal(c.state, row.element)
        value.issued[guid] = { ...row, remaining, ...(remaining ? {} : { status: 'expired' }) }
        if (!remaining) {
            delete value.active[group]
            deletes.push(row.guid)
        }
    }
    if (deletes.length) emit(c, { del_buffs: deletes })
    return true
}
export function heroFoodDue(state, now, key) {
    const value = ledger(state)
    if (!value || !Object.keys(value.active).length || !value.clock.online || value.clock.session !== scope(key))
        return false
    if (value.clock.paused) return false
    return (
        now - value.clock.at >= policy.checkpointSeconds ||
        (!value.clock.paused &&
            Object.values(value.active).some((id) => value.issued[id].remaining <= now - value.clock.at))
    )
}
export function enterHeroFoodSession(state, now, key) {
    delete state.heroFoodPause
    const previous = ledger(state)
    if (!previous) return
    // Resume only the last committed remaining duration. Never charge offline
    // time or retain an old session's pause flag after reconnect/restart.
    const value = draft(state, now, key, previous)
    value.clock = { at: now, paused: false, online: true, session: scope(key) }
}
export function leaveHeroFoodSession(c) {
    const value = ledger(c.state)
    if (!value || value.clock.session !== scope(c.combatSessionId)) return
    settleHeroFood(c)
    draft(c.state, c.now, c.combatSessionId).clock.online = false
}
export function acceptHeroFoodPause(c) {
    c.state.heroFoodPause = { session: scope(c.combatSessionId), paused: !!c.state.world.pause?.operate }
    if (!ledger(c.state)) return
    settleHeroFood(c)
    const value = draft(c.state, c.now, c.combatSessionId)
    // The handler has already accepted or retained the authoritative pause.
    value.clock.paused = !!c.state.world.pause?.operate
}
export function replayHeroFood(c) {
    const value = ledger(c.state)
    if (!value) return
    settleHeroFood(c)
    const updates = Object.values(c.state.heroFood.active).map((id) => {
        const row = c.state.heroFood.issued[id],
            current = compileHeroFoodDefinition(c.tables, row.itemId)
        ensure(
            current.buff.id === row.buffId &&
                current.buff.buffElementId === row.element &&
                current.buff.group === row.group,
            'Saved hero food source differs from its current definition',
            ErrorCode.GameConfig,
        )
        protectExternal(c.state, row.element)
        return info(row)
    })
    // Independent delete frames first: Lua updates-before-deletes and the
    // world consumer deletes-before-updates cannot share an overlapping frame.
    emit(c, { del_buffs: Object.keys(value.issued).map(Number), update_buffs: updates })
}
export function useHeroFood(c, request, store) {
    requirePolicy()
    ledger(c.state)
    ensure(uint(request.num) && request.num > 0, 'Food quantity is missing', ErrorCode.UseItemSendNumZero)
    ensure(request.num === 1, 'Multiple hero food portions are outside the local model', ErrorCode.UseItemArgFail)
    ensure(
        Array.isArray(request.args) &&
            request.args.length === 2 &&
            request.args.every((value) => value === 0 || value === '0'),
        'Hero food requires target pair [0,0]',
        ErrorCode.UseItemArgFail,
    )
    const { buff } = compileHeroFoodDefinition(c.tables, request.itemid)
    protectExternal(c.state, buff.buffElementId)
    ensure(
        !Object.entries(c.state.heroFood?.active ?? {}).some(
            ([group, guid]) =>
                group !== String(buff.group) && c.state.heroFood.issued[guid].element === buff.buffElementId,
        ),
        'Food groups share an element that cannot be independently removed',
        ErrorCode.FunctionClosed,
    )
    ensure(
        typeof c.combatSessionId === 'string' && c.combatSessionId.length > 0 && uint(c.now),
        'Hero food requires an entered session',
        ErrorCode.HaveNotEnterGame,
    )
    settleHeroFood(c)
    const previous = ledger(c.state),
        old = previous?.issued[previous.active[buff.group]]
    if (old) protectExternal(c.state, old.element)
    const guid = allocateWorldBuffGuid(store, c.id, c.state, c.tables)
    spend(c.state, new Map([[request.itemid, 1]]), 0, c.now)
    const value = draft(c.state, c.now, c.combatSessionId, previous)
    value.clock.at = c.now
    if (old) value.issued[old.guid] = { ...old, status: 'replaced' }
    const row = {
        guid,
        itemId: request.itemid,
        buffId: buff.id,
        element: buff.buffElementId,
        group: buff.group,
        duration: buff.duration,
        remaining: buff.duration,
        acceptedAt: c.now,
        status: 'active',
    }
    value.issued[guid] = row
    value.active[buff.group] = guid
    recordManualFoodUse(c, request.itemid, 1, 'hero')
    syncPlayer({ ...c, push: c.pushBefore })
    emit(c, { ...(old ? { del_buffs: [old.guid] } : {}), update_buffs: [info(row)] })
    return { rewards: [] }
}
