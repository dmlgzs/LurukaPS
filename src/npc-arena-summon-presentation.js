import timing from '../configs/npc-arena-summon-timing.json' with { type: 'json' }
import { arenaContext, arenaMillis, arenaActionMillis, arenaPauseAnchorMillis } from './npc-kibo-time.js'
import { npcArenaClockPauseTotal, publishNpcArenaClock } from './npc-kibo-campaign-clock.js'
import { shiftArenaSimulationClocks } from './npc-kibo-simulation-clocks.js'
import { advanceArenaScores, arenaHand, advanceArenaEnergy, publishArenaEnergy } from './npc-kibo-clock.js'
import { advanceArenaSp } from './npc-kibo-sp.js'
import { arenaFeverInfo } from './npc-kibo-stage-buffs.js'
import { recordArenaSkillOrigin } from './npc-kibo-origins.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const parameters = new WeakMap()
const modelWarnings = new Set()
function settings(tables) {
    if (!parameters.has(tables)) {
        const game = new Map(tables.get('game').map((row) => [row.title, row.value]))
        const count = Number(game.get('KIBO_DUEL_SUMMON_NORM_TIMELINE_COUNT'))
        const cooldown = Number(game.get('KIBO_DUEL_SUMMON_NORM_TIMELINE_COOLDOWN'))
        ensure(
            Number.isSafeInteger(count) && count >= 0 && Number.isSafeInteger(cooldown) && cooldown > 0,
            'Arena summon presentation parameters unavailable',
            ErrorCode.GameConfig,
        )
        parameters.set(tables, {
            count,
            cooldown,
            normal: Number(game.get('KIBO_DUEL_SUMMON_NORM_TIMELINE_SKILL')),
            key: Number(game.get('KIBO_DUEL_SUMMON_KEY_TIMELINE_SKILL')),
            normalEnabled: String(game.get('KIBO_DUEL_SUMMON_NORM_TIMELINE_SWITCH')).toLowerCase() === 'true',
        })
    }
    return parameters.get(tables)
}

function bodyIndex(tables, state, run) {
    const hero = state.player.heros_info.heros.find((row) => row.guid === run.trainer_guid)
    const clothes = tables
        .get('hero_clothing')
        .find((row) => row.clothingid === (hero?.hero_skin || run.trainer_conf_id))
    const unit = tables.find('unit', clothes?.unitId || tables.find('hero', run.trainer_conf_id)?.unitId)
    return Number(unit?.kiboArenaBodyType) - 1
}

export function arenaSummonPresentationChoice(c, actor) {
    const run = c.state.combat.npcDuel,
        config = settings(c.tables)
    const state = run.summon_presentation ?? {}
    ensure(
        Number.isSafeInteger(state.normal_count ?? 0) &&
            (state.normal_count ?? 0) >= 0 &&
            (state.normal_ready_at_ms === undefined ||
                (Number.isSafeInteger(state.normal_ready_at_ms) && state.normal_ready_at_ms >= 0)),
        'Invalid saved arena summon presentation state',
        ErrorCode.GameConfig,
    )
    const key =
        run.key_selection?.source_guid === actor.source_guid && !run.ever_summoned?.[actor.uuid] && !state.key_played
    if (key) return { key: true, skill_id: config.key }
    if (
        config.normalEnabled &&
        ((state.normal_count ?? 0) < config.count || arenaActionMillis(c) >= (state.normal_ready_at_ms ?? Infinity))
    )
        return { key: false, skill_id: config.normal }
    return null
}

export function publishArenaNoSummonMovie(c) {
    c.pushBefore('SCProtoSummonTimelinePlaySync', {
        play: false,
        start_time: String(arenaMillis(c)),
        is_key_summon: false,
    })
}

function freeze(c) {
    const run = c.state.combat.npcDuel,
        perform = run.summon_perform
    if (!perform || perform.paused) return false
    advanceArenaScores(c)
    advanceArenaSp(c)
    c.state.combat.npcDuel = {
        ...c.state.combat.npcDuel,
        summon_perform: { ...perform, paused: true, pause_started_ms: arenaMillis(c) },
    }
    c.pushBefore('SCProtoKiboDuelSkillPauseSync', { guid: run.trainer_guid, pause: true })
    publishNpcArenaClock(c)
    return true
}

export function beginArenaSummonPresentation(c, actor, move, replacement) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel,
        choice = arenaSummonPresentationChoice(c, actor)
    if (!choice) return false
    const model = timing.skills[String(choice.skill_id)],
        index = bodyIndex(c.tables, c.state, run)
    if (
        !model ||
        !Number.isFinite(model.fps) ||
        model.fps <= 0 ||
        !Number.isSafeInteger(model.pauseStartFrame) ||
        model.pauseStartFrame < 0 ||
        !Number.isSafeInteger(model.pauseFrameCount) ||
        model.pauseFrameCount <= 0 ||
        !model.clientBodyIndices?.includes(index)
    ) {
        const key = `${choice.skill_id}:${index}`
        if (!modelWarnings.has(key)) {
            modelWarnings.add(key)
            console.warn(
                '[npc-arena-summon] ' +
                    JSON.stringify({
                        event: 'unavailable-presentation-model',
                        skill: choice.skill_id,
                        bodyIndex: index,
                    }),
            )
        }
        return false
    }
    const now = arenaMillis(c),
        state = run.summon_presentation ?? {}
    c.state.combat.npcDuel = {
        ...run,
        action_started_at: run.action_started_at ?? run.regular_started_at,
        summon_presentation: {
            ...state,
            normal_count: (state.normal_count ?? 0) + (choice.key ? 0 : 1),
            normal_ready_at_ms: arenaActionMillis(c) + settings(c.tables).cooldown,
            key_played: state.key_played || choice.key,
        },
        summon_perform: {
            actor_uuid: actor.uuid,
            source_guid: actor.source_guid,
            replacement,
            move: { pos: { ...move.pos }, angle: move.angle },
            skill_id: choice.skill_id,
            skill_index: index,
            key: choice.key,
            issued_ms: now,
            pause_due_ms: now + Math.ceil((model.pauseStartFrame * 1000) / model.fps),
            end_ms: now + Math.ceil(((model.pauseStartFrame + model.pauseFrameCount) * 1000) / model.fps),
            paused: false,
        },
    }
    if (!model.pauseStartFrame) freeze(c)
    c.pushBefore('SCProtoSummonTimelinePlaySync', { play: true, start_time: String(now), is_key_summon: choice.key })
    return true
}

function close(c, deploy) {
    const run = c.state.combat?.npcDuel,
        perform = run?.summon_perform
    if (!perform) return false
    const now = arenaMillis(c),
        phase = c.state.multiCampaign?.arena_status
    const delta = perform.paused ? Math.max(0, now - arenaPauseAnchorMillis(run)) : 0
    c.state.combat.npcDuel = {
        ...run,
        ...(perform.paused ? shiftArenaSimulationClocks(run, delta, 4) : {}),
        clock_total_paused_ms: perform.paused ? npcArenaClockPauseTotal(run, now) : run.clock_total_paused_ms,
        clock_pause_checkpoint_ms: perform.paused ? (run.pause ? now : undefined) : run.clock_pause_checkpoint_ms,
        summon_perform: undefined,
        last_summon_perform: {
            skill_id: perform.skill_id,
            skill_index: perform.skill_index,
            issued_ms: perform.issued_ms,
        },
    }
    if (
        deploy &&
        phase === 4 &&
        !run.result &&
        run.map_id === c.state.world.map_id &&
        c.state.combat.entities[perform.actor_uuid]?.hp > 0 &&
        !run.in_fight[perform.actor_uuid] &&
        run.scores[1] > 0 &&
        run.scores[2] > 0
    ) {
        const replacement = run.in_fight[perform.replacement] ? perform.replacement : '0'
        deploy(c, run.actors[perform.actor_uuid], perform.move, replacement)
    }
    if (perform.paused) c.pushBefore('SCProtoKiboDuelSkillPauseSync', { guid: run.trainer_guid, pause: false })
    publishNpcArenaClock(c)
    if (phase === 4 && deploy) {
        c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
            status: 4,
            status_endtime: String(Math.ceil(c.state.combat.npcDuel.end_at)),
            enter_type: 0,
            ...arenaFeverInfo(c),
        })
        c.pushBefore('SCProtoKiboDuelArenaCardInfoSync', arenaHand(c.state))
        publishArenaEnergy(c)
    }
    return true
}

export function cancelArenaSummonPresentation(c) {
    return close(arenaContext(c), null)
}

export function advanceArenaSummonPresentation(c, deploy) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel,
        perform = run?.summon_perform
    if (!perform) return false
    if (
        run.result ||
        run.scores[1] <= 0 ||
        run.scores[2] <= 0 ||
        c.state.multiCampaign?.arena_status !== 4 ||
        run.map_id !== c.state.world.map_id
    ) {
        close(c, null)
        return false
    }
    if (
        !perform.paused &&
        !run.pause &&
        run.end_at * 1000 < perform.pause_due_ms &&
        arenaMillis(c) >= run.end_at * 1000
    ) {
        close(c, null)
        return false
    }
    advanceArenaEnergy(c)
    if (!perform.paused && arenaMillis(c) >= perform.pause_due_ms) freeze(c)
    if (arenaMillis(c) >= perform.end_ms) close(c, deploy)
    return !!c.state.combat.npcDuel.summon_perform
}

// These skills are UI-only echoes. Only a matching issued cast contributes an
// origin node; late owned-hero callbacks never replay a movie or spend energy.
export function consumeArenaSummonSkillEcho(c, request, stop = false) {
    const skill = Number(stop ? request.skill_id : request.skill?.skill_id)
    if (!timing.skills[String(skill)]) return false
    const guid = String(request.unit_id ?? '0'),
        run = c.state.combat?.npcDuel
    if (guid !== run?.trainer_guid && !c.state.player.heros_info.heros.some((hero) => hero.guid === guid)) return false
    const issued = run?.summon_perform ?? run?.last_summon_perform
    if (
        !stop &&
        run?.map_id === c.state.world.map_id &&
        issued?.skill_id === skill &&
        (request.skill.index ?? 0) === issued.skill_index
    )
        recordArenaSkillOrigin(c, request)
    return true
}
