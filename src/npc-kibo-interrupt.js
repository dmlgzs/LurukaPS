import durations from '../configs/npc-arena-cast-durations.json' with { type: 'json' }
import policy from '../configs/npc-arena-cast-policy.json' with { type: 'json' }
import { arenaMillis, arenaSimulationMillis, secondsToArenaMs } from './npc-kibo-time.js'
// Only interrupt live casts issued by this arena. Completed casts and
// unrelated hero skills have independent lifecycles.
export function stopArenaCasts(c, actors, emit = c.pushBefore) {
    const battle = c.state.combat,
        run = battle.npcDuel
    let casts, skills
    for (const uuid of actors) {
        const cast = run.arena_casts?.[uuid]
        if (!cast || cast.ended || cast.origin !== 'server') continue
        emit('CSProtoSkillStopSync', {
            unit_id: uuid,
            skill_id: cast.skill_id,
            op_time: String(arenaMillis(c)),
        })
        casts ??= { ...run.arena_casts }
        casts[uuid] = { ...cast, ended: true }
        if (battle.skills?.[uuid]?.skill?.skill_id === cast.skill_id) {
            skills ??= { ...battle.skills }
            delete skills[uuid]
        }
    }
    if (casts) battle.npcDuel = { ...run, arena_casts: casts }
    if (skills) battle.skills = skills
}

// A victim disappearing alone is not sufficient: active casts can finish
// against an empty position while another opponent remains on the field.
export function stopArenaCastsOnWipe(c) {
    const run = c.state.combat.npcDuel
    if (run.scores[1] <= 0 || run.scores[2] <= 0) return
    const field = Object.keys(run.in_fight)
    const camp = run.actors[field[0]]?.camp
    if (!camp || field.some((id) => run.actors[id].camp !== camp)) return
    stopArenaCasts(
        c,
        field.filter((id) => {
            const target = run.arena_casts?.[id]?.target
            return target && run.actors[target]?.camp !== camp && Object.hasOwn(run.dead, target)
        }),
        c.push,
    )
}

// Optional policy for a deadline reached inside a world pause. Never infer a
// missing trajectory or restart a wall timer when a presentation ends.
function pausedDeadline(state, uuid) {
    const { combat } = state,
        run = combat.npcDuel,
        cast = run.arena_casts?.[uuid]
    if (
        !cast ||
        cast.ended ||
        cast.origin !== 'server' ||
        cast.slot !== 206 ||
        !(combat.entities[uuid]?.hp > 0) ||
        !Number.isSafeInteger(cast.issued_track) ||
        durations.segment !== 0 ||
        !Number.isSafeInteger(cast.at)
    )
        return Infinity
    const track = durations.tracks[cast.skill_id + ':' + cast.issued_track]
    const rule = policy.pausedFrameTimeout
    if (!track || track[1] !== rule.fps || !(track[0] > 0)) return Infinity
    const ms = Math.round((track[0] * 1000) / track[1])
    const deadline = cast.at + ms + rule.graceMs
    return ms < policy.campaignLimitMs && deadline >= secondsToArenaMs(run.pause.server_at) ? deadline : Infinity
}

export function pausedCastDeadline(state) {
    const run = state.combat?.npcDuel
    if (
        !policy.pausedFrameTimeout.enabled ||
        !run?.pause ||
        run.summon_perform ||
        run.result ||
        run.map_id !== state.world.map_id ||
        state.multiCampaign?.arena_status !== 4
    )
        return Infinity
    let next = Infinity
    for (const uuid in run.in_fight) next = Math.min(next, pausedDeadline(state, uuid))
    return next
}

export function expirePausedCasts(c) {
    const now = arenaMillis(c)
    if (pausedCastDeadline(c.state) > now) return
    stopArenaCasts(
        c,
        Object.keys(c.state.combat.npcDuel.in_fight).filter((uuid) => pausedDeadline(c.state, uuid) <= now),
    )
}

// The raw cast timestamp remains available for matching network callbacks.
// Compare only timestamps in the same campaign domain, including across pauses.
export function expireArenaCasts(c) {
    const run = c.state.combat.npcDuel
    if (
        !run.arena_casts ||
        run.result ||
        run.map_id !== c.state.world.map_id ||
        c.state.multiCampaign?.arena_status !== 4
    )
        return
    const now = arenaSimulationMillis(c) - (run.clock_total_paused_ms ?? 0)
    let expired
    for (const uuid in run.in_fight) {
        const cast = run.arena_casts[uuid]
        if (
            !cast ||
            cast.ended ||
            cast.slot !== 206 ||
            cast.origin !== 'server' ||
            !Number.isSafeInteger(cast.campaign_start_ms) ||
            !(c.state.combat.entities[uuid]?.hp > 0)
        )
            continue
        if (now - cast.campaign_start_ms >= policy.campaignLimitMs) (expired ??= []).push(uuid)
    }
    if (expired) stopArenaCasts(c, expired)
}
