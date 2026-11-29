import model from '../configs/current-break-effects.json' with { type: 'json' }
import { pairs, specialAttributes } from './battle.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot, combatEnemyReportIsCurrent } from './combat-enemy-lifecycle.js'
import { boundedSet } from './combat-state.js'
import { observeArtifactSource } from './source-diagnostics.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

observeArtifactSource('combat-break-effects', model)
const F = Math.fround
// Current FormulaUtility.CalculateAttribute0600fa7b, BattlePropertyData
// SetPropertyId0600b1b2/GetPropertyValue0600b1b3. Timing uses battle_info's
// isCalRatio, not the display's isRatio or enemy.breakPoint (small-break %).
export function enemyBreakProperties(tables, definition) {
    const pack = tables.find('enemy_pack', definition.pack_id),
        enemy = tables.find('enemy', definition.config_id),
        property = tables.find('unit_property', pack?.propertyId || enemy?.propertyId),
        base = tables.find('template_value', property?.baseAttributeId),
        growth = tables.find(
            'template_value',
            (3000 + (pack?.templateID || enemy?.enemyType)) * 1000 + definition.level,
        )
    ensure(base && growth, 'Enemy break templates unavailable', ErrorCode.GameConfig)
    const a = pairs(base.baseAttribute),
        b = pairs(growth.baseAttribute)
    const value = (id, normalized) => {
        const row = tables.get('battle_info').find((r) => r.attrVal === id)
        ensure(row && a.has(id) && b.has(id), 'Enemy break attribute unavailable', ErrorCode.GameConfig)
        const ratio = normalized ? (row.isCalRatio === 1 ? 10000 : row.isCalRatio === 2 ? 1000 : 1) : 1,
            raw = F(F(a.get(id) * b.get(id)) / (specialAttributes.has(id) ? 10000 : 1))
        let result = F(raw / ratio)
        if (row.useMininumValue) result = Math.max(result, F(row.minimumValue / ratio))
        if (row.useMaximumValue) result = Math.min(result, F(row.maximumValue / ratio))
        return result
    }
    const max = Math.trunc(value(201, false)),
        breakMs = Math.round(value(219, true) * 1000),
        endMs = Math.round(value(220, true) * 1000)
    ensure(
        max > 0 && max <= 0x7fffffff && breakMs > 0 && endMs >= 0 && Number.isSafeInteger(breakMs + endMs),
        'Enemy break attributes are invalid',
        ErrorCode.GameConfig,
    )
    return { max, breakMs, endMs }
}
function current(state, id, record) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)]
    return (
        battle?.map_id === state.world.map_id &&
        !state.sharedTeamRun &&
        activation?.active &&
        activation.generation === record.generation &&
        activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] === record.pack_id &&
        battle.entities?.[id]?.hp !== 0 &&
        !(battle.enemyTerminals?.[id]?.generation === record.generation && battle.enemyTerminals[id].hp === 0)
    )
}
function publish(c, id, record, weakState, value, ms) {
    const val = { val: value, max_val: record.max, weak_state: weakState, chg_time_p: String(ms) }
    c.state.combat.breakValues = { ...c.state.combat.breakValues, [id]: { ...val, updated_at: c.now } }
    c.push('CSProtoFightBreakNtf', { infos: [{ tarId: id, attackerId: record.attacker, val }] })
}
// Called after the normal element journal has applied each row. An add and
// delete in the same batch still executes once, in their actual sender order.
export function observeServerBreakElement(c, e) {
    if (e.op !== 1 || c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const effect = model.effects.find((row) => row.elementId === e.buff?.cfg_id)
    if (!effect) return
    ensure(
        model.format === 1 &&
            effect.coefficient === -10000 &&
            effect.formulaId === 10003 &&
            c.tables.find('element_formula', 10003)?.functionOutput === 'target.WEAKNESS_POINT_MAX[0]*A/10000',
        'Server break effect formula is unavailable',
        ErrorCode.GameConfig,
    )
    const battle = c.state.combat,
        id = e.tar_id,
        buff = e.buff,
        activation = battle.enemyActivations?.[combatEnemyRoot(id)],
        cast = battle.skills?.[id],
        time = e.verify_info?.op_time
    if (
        !activation?.active ||
        !cast ||
        cast.skill?.skill_id !== effect.skillId ||
        buff.from_type !== 1 ||
        buff.from_params !== effect.skillId ||
        e.verify_info?.source_type !== 1 ||
        String(e.verify_info.source_id) !== String(effect.behaviorId) ||
        buff.attacker_id !== id ||
        buff.executor_id !== id ||
        buff.creator_id !== id ||
        !time ||
        !combatEnemyReportIsCurrent(c.state, id, time) ||
        BigInt(time) < BigInt(cast.op_time ?? '0') ||
        BigInt(time) > BigInt(c.arena_now_ms + 5000)
    )
        return
    const definition = enemyDefinition(c.tables, c.state, id),
        slot = Number((BigInt(id) >> 32n) & 0xffffffn)
    if (
        !definition ||
        definition.npc_duel ||
        definition.pack_id !== activation.packIds[slot] ||
        !(battle.entities?.[id]?.hp > 0) ||
        battle.entities[id].alive_state !== 0
    )
        return
    const skills = pairs(c.tables.find('enemy', definition.config_id)?.skillList)
    if (![...skills.values()].includes(effect.skillId)) return
    // Dynamic toughness mode1 is multiplayer-only in current0600ca40.
    // Other dynamic modes need their own recovered calculation, not a silent base-value fallback.
    const pack = c.tables.find('enemy_pack', definition.pack_id)
    if (![0, 1].includes(pack?.EnableDynamicToughness ?? 0)) {
        console.warn('[combat-break] unsupported solo dynamic toughness', definition.pack_id)
        return
    }
    if (
        effect.locks.some(
            (lock) =>
                lock.percent > 0 &&
                Object.values(battle.elements).some((row) => row.tar_id === id && row.buff?.cfg_id === lock.elementId),
        )
    )
        return
    const key = JSON.stringify([
        battle.runtimeEpoch,
        activation.generation,
        id,
        cast.op_time,
        effect.skillId,
        effect.behaviorId,
    ])
    if (battle.serverBreakReceipts?.[key]) return
    const properties = enemyBreakProperties(c.tables, definition),
        ms = c.arena_now_ms,
        record = {
            ...properties,
            generation: activation.generation,
            pack_id: definition.pack_id,
            attacker: id,
            start_ms: ms,
            end_ms: ms + properties.breakMs,
            finish_ms: ms + properties.breakMs + properties.endMs,
            next_ms: Math.min(ms + 1000, ms + properties.breakMs),
            weak_state: 1,
        }
    ensure(Number.isSafeInteger(ms), 'Invalid break clock', ErrorCode.GameConfig)
    battle.serverBreakReceipts = { ...battle.serverBreakReceipts }
    boundedSet(battle.serverBreakReceipts, key, { element_id: effect.elementId, time: c.now }, 256)
    battle.serverBreaks = { ...battle.serverBreaks, [id]: record }
    publish(c, id, record, 1, 0, ms)
}
export function serverBreakDue(state, ms) {
    return Object.values(state.combat?.serverBreaks ?? {}).some((r) => ms >= r.next_ms)
}
export function tickServerBreaks(c) {
    const battle = c.state.combat
    if (!battle?.serverBreaks) return
    const ms = c.arena_now_ms
    for (const [id, record] of Object.entries(battle.serverBreaks)) {
        if (ms < record.next_ms) continue
        battle.serverBreaks = { ...battle.serverBreaks }
        if (!current(c.state, id, record)) {
            delete battle.serverBreaks[id]
            continue
        }
        // Deliver both boundaries after a delayed tick, rather than skipping
        // the ending transition or restarting a duration from receipt time.
        if (record.weak_state === 1 && ms >= record.end_ms) publish(c, id, record, 2, record.max, ms)
        if (ms >= record.finish_ms) {
            publish(c, id, record, 0, record.max, ms)
            delete battle.serverBreaks[id]
        } else {
            const ending = ms >= record.end_ms
            if (!ending)
                publish(
                    c,
                    id,
                    record,
                    1,
                    Math.trunc(record.max * Math.min(1, (ms - record.start_ms) / record.breakMs)),
                    ms,
                )
            battle.serverBreaks[id] = {
                ...record,
                weak_state: ending ? 2 : 1,
                next_ms: ending ? record.finish_ms : Math.min(ms + 1000, record.end_ms),
            }
        }
    }
}
