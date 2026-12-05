import link from '../configs/current-break-link.json' with { type: 'json' }
import timings from '../configs/current-break-timings.json' with { type: 'json' }
import policy from '../configs/combat-break-policy.json' with { type: 'json' }
import { combatEnemyRoot, combatEnemyReportIsCurrent } from './combat-enemy-lifecycle.js'
import { enemyDefinition } from './enemy-state.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { isPlayerDamageSource } from './damage-owner.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { holdServerBreakUntil } from './combat-break.js'
import { observeArtifactSources } from './source-diagnostics.js'

observeArtifactSources('combat-break-link', link.sources)
const time = (c) => c.arena_now_ms ?? c.now * 1000
// Current SkillService.SendSkillStart060007b4 sets bit0 only from
// SkillStartInfo.breakCombine, copied from SkillTransmitArgs by0600c3c0.
const BREAK_COMBINE_CAST_MASK = 1
const active = (row) => row && ['window', 'attacking', 'finisher'].includes(row.phase)
const setting = (tables, title) => Number(tables.get('game').find((row) => row.title === title)?.value)
function valid(state, id, row) {
    const activation = state.combat?.enemyActivations?.[combatEnemyRoot(id)]
    return (
        state.combat?.map_id === state.world.map_id &&
        !state.sharedTeamRun &&
        activation?.active &&
        activation.generation === row.generation &&
        state.combat.entities[id]?.hp > 0
    )
}
function save(c, id, row) {
    c.state.combat.breakCombines = { ...c.state.combat.breakCombines, [id]: row }
}
export function isBreakCombineHeld(state, id) {
    const row = state.combat?.breakCombines?.[id]
    return active(row) && valid(state, id, row)
}
function close(c, id, row, at, finished = false) {
    holdServerBreakUntil(c, id, at, row.generation)
    if (finished && row.hero_guid) c.push('SCProtoBreakCombineAttackFinishSync', { target_uuid: id })
    // Finish consumer reads participant state; TimerEnd clears that state.
    c.push('SCProtoBreakCombineAttackTimerEnd', { uuid: id })
    save(c, id, { ...row, phase: finished ? 'finished' : 'closed', finished_at: at })
}
export function observeBreakCombinePoints(c, id, previous, record) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const definition = enemyDefinition(c.tables, c.state, id),
        enemy = c.tables.find('enemy', definition?.config_id)
    if (!enemy?.hpBarWeakness) return
    const old = c.state.combat.breakCombines?.[id],
        same = old?.generation === record.generation,
        full = record.weak_state === 1 && previous.weak_state !== 1,
        thresholds = String(enemy.kinsAtkPoint ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number),
        small =
            previous.value > record.value &&
            thresholds.some(
                (point) =>
                    previous.value > (previous.max * point) / 10000 && record.value <= (record.max * point) / 10000,
            )
    if (!full && (!small || (same && old.small_consumed))) return
    if (same && active(old)) {
        if (!full || old.kind === 'full') return
        close(c, id, old, time(c))
    }
    const duration = setting(c.tables, 'PET_BREAKSKILL_TIMER')
    ensure(
        Number.isSafeInteger(duration) && duration > 0,
        'Break combine timer configuration unavailable',
        ErrorCode.GameConfig,
    )
    const row = {
        generation: record.generation,
        phase: 'window',
        kind: full ? 'full' : 'small',
        start_ms: time(c),
        end_ms: time(c) + duration,
        small_consumed: (same && old.small_consumed) || false,
        sum_damage: '0',
        player_id: c.id,
    }
    save(c, id, row)
    c.push('SCProtoBreakCombineAttackTimerBegin', { uuid: id, end_time: String(row.end_ms), player_num: 1 })
}
export function recordBreakCombineDamage(c, hurt, acceptedDamage) {
    const id = hurt.tar_id,
        row = c.state.combat.breakCombines?.[id]
    if (!row || row.phase !== 'attacking' || !valid(c.state, id, row) || !isPlayerDamageSource(c.state, hurt.from_id))
        return
    const amount = Math.max(0, Math.trunc(acceptedDamage))
    ensure(policy.combineDamageBasis === 'accepted-hp-loss', 'Unsupported combine damage policy', ErrorCode.GameConfig)
    ensure(Number.isSafeInteger(amount), 'Invalid accepted combine damage', ErrorCode.GameConfig)
    save(c, id, { ...row, sum_damage: (BigInt(row.sum_damage) + BigInt(amount)).toString() })
}
export function consumeSmallBreakHit(c, id, source) {
    const row = c.state.combat.breakCombines?.[id]
    if (
        row?.phase !== 'attacking' ||
        row.kind !== 'small' ||
        row.small_hit ||
        !valid(c.state, id, row) ||
        !isPlayerDamageSource(c.state, source)
    )
        return false
    save(c, id, { ...row, small_hit: true })
    return true
}
function durationWithGrace(duration) {
    ensure(
        policy.local === true &&
            Number.isSafeInteger(policy.clientCompletionGraceMs) &&
            policy.clientCompletionGraceMs >= 0,
        'Break completion policy is malformed',
        ErrorCode.GameConfig,
    )
    return duration + policy.clientCompletionGraceMs
}
export function observeBreakCombineCast(c, actor, request, stopped = false) {
    const skill = Number(request.skill?.skill_id ?? request.skill_id),
        ms = time(c)
    for (const [id, row] of Object.entries(c.state.combat.breakCombines ?? {})) {
        if (!active(row) || row.hero_guid !== actor || !valid(c.state, id, row)) continue
        if (
            row.phase === 'attacking' &&
            !stopped &&
            !row.initial_skill &&
            ((request.skill?.cast_mask ?? 0) & BREAK_COMBINE_CAST_MASK) !== 0
        ) {
            const timing = timings.skills[skill],
                index = request.skill?.index ?? 0,
                frames = timing?.frames[index]
            ensure(frames > 0 && timing.fps > 0, 'Break initial skill timing is unavailable', ErrorCode.GameConfig)
            save(c, id, {
                ...row,
                initial_skill: skill,
                initial_op_time: String(request.op_time ?? ms),
                end_ms: ms + durationWithGrace(Math.ceil((frames * 1000) / timing.fps)),
            })
        }
        if (row.phase !== 'finisher' || skill !== link.skillId) continue
        if (!stopped) save(c, id, { ...row, link_started: true, link_op_time: String(request.op_time ?? ms) })
        else if (row.link_started && BigInt(request.op_time ?? ms) >= BigInt(row.link_op_time))
            close(c, id, row, ms, true)
    }
}
export function breakCombineDue(state, ms) {
    return Object.entries(state.combat?.breakCombines ?? {}).some(
        ([id, row]) =>
            active(row) &&
            (!valid(state, id, row) ||
                ms >= row.end_ms ||
                (row.phase !== 'window' && ms >= (row.last_tick_ms ?? row.start_ms) + 1000)),
    )
}
export function tickBreakCombines(c) {
    const ms = time(c)
    for (const [id, row] of Object.entries(c.state.combat?.breakCombines ?? {})) {
        if (!active(row)) continue
        if (!valid(c.state, id, row)) {
            close(c, id, row, ms)
            continue
        }
        if (row.phase !== 'window') {
            if (c.state.world.pause?.operate) {
                const elapsed = Math.max(0, ms - (row.last_tick_ms ?? row.start_ms))
                save(c, id, { ...row, last_tick_ms: ms, end_ms: row.end_ms + elapsed })
                continue
            }
            save(c, id, { ...row, last_tick_ms: ms })
        }
        if (ms < row.end_ms) continue
        close(c, id, row, row.end_ms, row.phase === 'finisher')
    }
}
export function breakCombineSnapshot(c, id) {
    const row = c.state.combat?.breakCombines?.[id]
    if (!active(row) || !valid(c.state, id, row) || time(c) >= row.end_ms) return null
    return {
        end_time: String(row.end_ms),
        player_num: 1,
        sum_damage: row.sum_damage,
        triggereds: row.hero_guid ? [{ uuid: row.hero_guid, hero_id: row.hero_id, player_id: row.player_id }] : [],
    }
}
export function registerBreakCombine(on) {
    on('BreakCombineAttackBegin', (c, request) => {
        ensure(
            !c.state.sharedTeamRun,
            'Shared Break combine is not supported by the solo controller',
            ErrorCode.FunctionClosed,
        )
        const id = String(request.target_uuid),
            uuid = String(request.uuid),
            row = c.state.combat?.breakCombines?.[id]
        ensure(row && valid(c.state, id, row), 'Break combine target is not active', ErrorCode.InvalidLogic)
        if (row.hero_guid === uuid && ['attacking', 'finisher', 'finished', 'closed'].includes(row.phase)) return
        ensure(
            row.phase === 'window' && time(c) < row.end_ms,
            'Break combine window has expired',
            ErrorCode.InvalidLogic,
        )
        const manager = activeFormationManager(c.state),
            formation = manager?.groups.find((g) => g.id === manager.cur_group),
            hero = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].find((h) => h.guid === uuid),
            info = c.state.player.heros_info.battle_infos.find((h) => h.hero_id === uuid)
        ensure(
            hero && formation?.heros.some((slot) => slot.hero_id === uuid) && (info?.hp ?? 0) > 0,
            'Break combine hero is not alive in the active formation',
            ErrorCode.InvalidLogic,
        )
        const next = {
            ...row,
            phase: 'attacking',
            hero_guid: uuid,
            hero_id: hero.conf_id,
            // The admitted finite selection window bounds an abandoned initial cast.
            end_ms: row.end_ms,
            last_tick_ms: time(c),
            small_consumed: row.small_consumed || row.kind === 'small',
        }
        save(c, id, next)
        c.push('SCProtoBreakCombineAttackBeginSync', {
            target_uuid: id,
            obj_info: { uuid, hero_id: hero.conf_id, player_id: c.id },
        })
    })
    on('BreakCombineAttackPlayerEnd', (c, request) => {
        const id = String(request.target_uuid),
            row = c.state.combat?.breakCombines?.[id]
        ensure(row && valid(c.state, id, row), 'Break combine target is not active', ErrorCode.InvalidLogic)
        if (['finisher', 'finished', 'closed'].includes(row.phase)) return
        ensure(
            row.phase === 'attacking' && row.initial_skill,
            'Break combine initial cast was not observed',
            ErrorCode.InvalidLogic,
        )
        ensure(
            setting(c.tables, 'LINK_SKILL') === link.skillId && link.fps > 0 && link.frames[link.singlePlayerIndex] > 0,
            'Break link skill configuration is unavailable',
            ErrorCode.GameConfig,
        )
        const duration = durationWithGrace(Math.ceil((link.frames[link.singlePlayerIndex] * 1000) / link.fps)),
            ms = time(c)
        save(c, id, { ...row, phase: 'finisher', end_ms: ms + duration, finisher_started_at: ms, last_tick_ms: ms })
        c.push('SCProtoBreakCombineSkillAttackStartSync', {
            target_uuid: id,
            last_attack_player_id: c.id,
            sum_damage: row.sum_damage,
            player_num: 1,
        })
    })
}
