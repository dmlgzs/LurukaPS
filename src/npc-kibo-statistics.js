import { arenaContext } from './npc-kibo-time.js'
import { recordArenaKillEvent } from './npc-kibo-kill-events.js'
// KiBoDuelStore merges 10756 by battle UUID. Live updates contain absolute
// totals only for changed actors. A roster slot alone is not a battle record.
export function npcArenaStatistics(state, since = null) {
    const run = state.combat.npcDuel
    const damage_record = []
    for (const [uuid, row] of Object.entries(run.statistics ?? {})) {
        const actor = run.actors[uuid]
        if (!actor || (since !== null && (row.revision ?? 0) <= since)) continue
        damage_record.push({
            uuid,
            owner_id: String(actor.camp === 1 ? state.player.basic_info.id : run.npc_id),
            conf_id: actor.config_id,
            // Live arena uses owner_id. Full replay may run before the arena
            // exists, when the client still branches on SelfCamp/EnemyCamp.
            camp: since === null ? (actor.camp === 1 ? 6 : 5) : 0,
            damage: row.damage ?? 0,
            take_damage: row.take_damage ?? 0,
            heal: row.heal ?? 0,
            kill: row.kill ?? 0,
            destroy_tower: row.destroy_tower ?? 0,
            destroy_clam: row.destroy_clam ?? 0,
        })
    }
    return { damage_record }
}

function sourceActor(state, source) {
    const run = state.combat.npcDuel,
        seen = new Set()
    let uuid = String(source ?? '0')
    while (uuid !== '0' && !seen.has(uuid) && seen.size < 16) {
        if (run.actors[uuid]) return run.actors[uuid]
        seen.add(uuid)
        uuid = String(state.combat.summons?.[uuid]?.owner_id ?? state.combat.entities[uuid]?.owner_id ?? '0')
    }
}

export function recordArenaHpStatistics(c, target, source, before, after, evidence) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel,
        victim = run?.actors[target]
    if (
        !victim ||
        run.map_id !== c.state.world.map_id ||
        c.state.multiCampaign?.arena_status !== 4 ||
        !run.in_fight[target] ||
        !Number.isInteger(before) ||
        !Number.isInteger(after) ||
        before === after
    )
        return
    const attacker = sourceActor(c.state, source)
    // RecordManager.RecordDamage excludes self damage. Count only accepted
    // HP transitions: overkill, overheal and repeated hits on corpses cannot
    // inflate these server statistics. Shield-only damage is not inferred.
    if (after < before && attacker?.uuid === target) return
    const statistics = { ...run.statistics }
    const revision = (run.statistics_revision ?? 0) + 1
    const add = (uuid, key, amount) => {
        const old = statistics[uuid] ?? {}
        const value = Math.min(0xffffffff, (old[key] ?? 0) + amount)
        if (old[key] !== value) statistics[uuid] = { ...old, [key]: value, revision }
    }
    if (after < before) {
        add(target, 'take_damage', before - after)
        if (attacker) {
            add(attacker.uuid, 'damage', before - after)
            if (before > 0 && after === 0 && attacker.camp !== victim.camp) add(attacker.uuid, 'kill', 1)
        }
    } else if (attacker) add(attacker.uuid, 'heal', after - before)
    else return
    c.state.combat.npcDuel = { ...run, statistics, statistics_revision: revision }
    if (before > 0 && after === 0 && attacker && attacker.camp !== victim.camp) {
        recordArenaKillEvent(c, victim, attacker, evidence)
        const detail = (actor) => ({
            uuid: actor.uuid,
            conf_id: actor.config_id,
            camp: actor.camp === 1 ? 6 : 5,
            fo_type: 20,
            level: actor.level,
        })
        // Publish only after this request's accepted HP/score transitions.
        // Timing-goal evidence is independent of the confirmed kill notice.
        return { from: detail(attacker), to: detail(victim) }
    }
}

export function publishArenaStatistics(c, force = false) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    if (!run || run.map_id !== c.state.world.map_id) return
    const revision = run.statistics_revision ?? 0
    const second = Math.floor(c.now)
    if (!force && (revision === (run.statistics_synced_revision ?? 0) || run.statistics_sync_at === second)) return
    const packet = npcArenaStatistics(c.state, force ? null : (run.statistics_synced_revision ?? 0))
    if (packet.damage_record.length) (c.pushBefore ?? c.push)('CSProtoKiboDuelStatsSync', packet)
    else if (force) return
    c.state.combat.npcDuel = { ...run, statistics_synced_revision: revision, statistics_sync_at: second }
}
