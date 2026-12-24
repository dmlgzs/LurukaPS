import { readDraftField } from './dirty-rows.js'
import { createHash } from 'node:crypto'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { enemyDefinition } from './enemy-state.js'
import { activeFormationManager, temporaryHeroes, temporaryPets } from './trial-actors.js'
import { friendlyPetLife } from './friendly-pet-state.js'
import { boundedSet, u64 } from './combat-state.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const time = (c) => c.arena_now_ms ?? c.now * 1000,
    active = (row) => row && ['window', 'attacking'].includes(row.phase)
function current(state, id, row) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)],
        slot = Number((BigInt(id) >> 32n) & 0xffffffn),
        terminal = battle?.enemyTerminals?.[id]
    return (
        battle?.map_id === state.world.map_id &&
        battle.runtimeEpoch === row.runtime &&
        activation?.active &&
        activation.generation === row.generation &&
        activation.packIds[slot] === row.pack &&
        battle.entities?.[id]?.hp !== 0 &&
        !(terminal?.generation === row.generation && terminal.hp === 0)
    )
}
function save(c, id, row) {
    const next = { ...c.state.combat.jointStrikes }
    boundedSet(next, id, row, 256)
    c.state.combat.jointStrikes = next
}
function close(c, id, row) {
    if (row.shown) c.push('SCProtoTeamCombineAttackTimerEnd', { uuid: id })
    save(c, id, { ...row, phase: 'closed', shown: false })
}
// Prior solo windows were inferred as hero/ultimate finishers. Retire only
// that transient controller, never HP, weakness receipts or story state.
export function retireInferredBreakCombines(c) {
    const battle = c.state.combat
    if (!battle || battle.jointStrikeModel === 1 || c.state.sharedTeamRun || battle.npcDuel) return
    const next = { ...battle.breakCombines }
    for (const [id, row] of Object.entries(next)) {
        if (!['window', 'attacking', 'finisher'].includes(row?.phase)) continue
        next[id] = { ...row, phase: 'closed', retired_reason: 'native-joint-strike-path' }
        if (/^[1-9]\d{0,19}$/.test(id)) c.push('SCProtoBreakCombineAttackTimerEnd', { uuid: id })
    }
    battle.breakCombines = next
    battle.jointStrikeModel = 1
}
export function observeJointStrikePoints(c, id, previous, record) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const definition = enemyDefinition(c.tables, c.state, id, c.fixedSpawns),
        enemy = c.tables.find('enemy', definition?.config_id)
    if (enemy?.hpBarWeakness !== 1) return
    let old = c.state.combat.jointStrikes?.[id]
    const ms = time(c),
        bigPoint = Math.fround(Math.fround(enemy.breakPoint / 10000) * record.max)
    if (
        active(old) &&
        (!current(c.state, id, old) || ms >= old.end || (old.phase === 'window' && record.value <= bigPoint))
    ) {
        close(c, id, old)
        old = undefined
    }
    if (record.weak_state !== 0 || record.value <= bigPoint || record.value >= previous.value) return
    const points = String(enemy.kinsAtkPoint ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    let index = 0
    for (let i = points.length - 1; i >= 0; i--) {
        const threshold = Math.fround(Math.fround(points[i] / 10000) * record.max)
        if (previous.value > threshold && record.value <= threshold) {
            index = points.length - i
            break
        }
    }
    if (!index) return
    if (old?.phase === 'window' && current(c.state, id, old) && old.index === index && ms < old.end) return
    const duration = Number(c.tables.get('game').find((r) => r.title === 'PET_BREAKSKILL_TIMER')?.value)
    ensure(
        Number.isSafeInteger(ms) &&
            Number.isSafeInteger(duration) &&
            duration > 0 &&
            Number.isSafeInteger(ms + duration),
        'Joint strike timer configuration is damaged',
        ErrorCode.GameConfig,
    )
    if (old?.shown) close(c, id, old)
    const row = {
        phase: 'window',
        shown: true,
        runtime: c.state.combat.runtimeEpoch,
        generation: record.generation,
        pack: definition.pack_id,
        index,
        begin: ms,
        end: ms + duration,
    }
    save(c, id, row)
    c.push('SCProtoTeamCombineAttackTimerBegin', {
        uuid: id,
        index,
        begin_time: String(row.begin),
        end_time: String(row.end),
        is_little: true,
    })
}
export function beginJointStrike(c, request, actor) {
    ensure(
        !c.sharedBattle && !c.state.sharedTeamRun && !c.state.combat?.npcDuel,
        'Shared joint strike is not implemented',
        ErrorCode.FunctionClosed,
    )
    const id = u64(request.target_uuid),
        index = request.index,
        uuid = u64(actor),
        definition = enemyDefinition(c.tables, c.state, id, c.fixedSpawns)
    ensure(definition, 'Joint strike target is not in the current scene', ErrorCode.InvalidTarget)
    ensure(Number.isSafeInteger(index) && index > 0, 'Joint strike index is invalid', ErrorCode.InvalidArgument)
    const manager = activeFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group),
        slot = group?.heros.find((r) => r.hero_id === uuid),
        hero = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].find((h) => h.guid === uuid),
        info = c.state.player.heros_info.battle_infos.find((r) => r.hero_id === uuid),
        pet = [...c.state.pets, ...temporaryPets(c.state)].find((p) => p.guid === slot?.pet_id),
        life = pet && friendlyPetLife(c.state, pet.guid)
    ensure(
        hero && slot && info?.hp > 0 && pet && (!life || (life.hp > 0 && life.alive_state === 0)),
        'Joint strike needs an alive active hero and bound pet',
        ErrorCode.InvalidLogic,
    )
    const key = c.requestKey && createHash('sha256').update(c.requestKey).digest('hex'),
        previous = key && c.state.combat?.jointStrikeReceipts?.[key]
    if (previous) {
        ensure(
            previous.target_uuid === id && previous.index === index && previous.uuid === uuid,
            'Joint strike request identity changed',
            ErrorCode.InvalidArgument,
        )
        return { ...previous }
    }
    const row = c.state.combat.jointStrikes?.[id],
        reply = { target_uuid: id, index, success: false, uuid }
    if (
        !active(row) ||
        !current(c.state, id, row) ||
        row.index !== index ||
        time(c) >= row.end ||
        (row.phase === 'attacking' && row.hero !== uuid)
    )
        return reply
    reply.success = true
    if (row.phase === 'window') {
        save(c, id, { ...row, phase: 'attacking', shown: false, hero: uuid, pet: pet.guid })
        // The owner ACK invokes native CastJointStrikeSkill (hero208/pet601).
        // TimerEnd must follow it or the native window identity check aborts.
        c.push('SCProtoTeamCombineAttackTimerEnd', { uuid: id })
    }
    if (key) {
        const receipts = { ...c.state.combat.jointStrikeReceipts }
        boundedSet(receipts, key, reply, 64)
        c.state.combat.jointStrikeReceipts = receipts
    }
    return reply
}
export function endJointStrike(c, actor, id) {
    const row = c.state.combat?.jointStrikes?.[id]
    if (row?.phase === 'attacking' && row.hero === actor) close(c, id, row)
}
export function consumeJointStrikeHit(c, id, actor) {
    const row = c.state.combat?.jointStrikes?.[id]
    if (
        row?.phase !== 'attacking' ||
        row.hit ||
        time(c) >= row.end ||
        !current(c.state, id, row) ||
        ![row.hero, row.pet].includes(actor)
    )
        return false
    save(c, id, { ...row, hit: true })
    return true
}
export function jointStrikeDue(state, ms) {
    return (
        Object.entries(state.combat?.jointStrikes ?? {}).some(
            ([id, row]) => active(row) && (!current(state, id, row) || ms >= row.end),
        ) ||
        (state.combat?.jointStrikeModel !== 1 &&
            Object.values(state.combat?.breakCombines ?? {}).some((row) =>
                ['window', 'attacking', 'finisher'].includes(row?.phase),
            ))
    )
}
export function tickJointStrikes(c) {
    retireInferredBreakCombines(c)
    const rows = c.state.combat && readDraftField(c.state.combat, 'jointStrikes')
    if (!rows || !Object.values(rows).some(active)) return
    for (const [id, row] of Object.entries(c.state.combat.jointStrikes))
        if (active(row) && (!current(c.state, id, row) || time(c) >= row.end)) close(c, id, row)
}
