import { arenaMillis } from './npc-kibo-time.js'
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
