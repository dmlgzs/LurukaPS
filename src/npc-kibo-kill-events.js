// Source facts only. In particular, a client flush timestamp must never be
// labelled as a proven per-hit operation time or used to approve a policy.
const object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff,
    maximum = 0xffffffffffffffffn,
    warned = new Set()
function timestamp(value) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return null
    const text = String(value ?? '')
    return /^(0|[1-9]\d{0,19})$/.test(text) && BigInt(text) > 0n && BigInt(text) <= maximum ? text : null
}
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[npc-kill-events] ' + JSON.stringify({ reason, action: 'retain-normal-kill-without-unproven-time' }),
        )
    } catch {}
}
// Called only after the existing HP statistics accept an opposing-camp kill.
// The owner has already been resolved through the bounded summon-owner chain.
export function recordArenaKillEvent(c, victim, actor, evidence) {
    try {
        const run = c.state.combat?.npcDuel,
            hurt = evidence?.hurt,
            duel = c.tables.find('kibo_duel', run?.duel_id)
        if (
            !run ||
            c.state.sharedTeamRun ||
            run.result ||
            run.map_id !== c.state.world.map_id ||
            c.state.multiCampaign?.arena_status !== 4 ||
            duel?.type !== 1 ||
            duel.duelMode !== 1 ||
            actor.camp !== 1 ||
            victim.camp !== 2 ||
            run.actors[actor.uuid] !== actor ||
            run.actors[victim.uuid] !== victim ||
            !run.in_fight[victim.uuid] ||
            c.state.combat.entities[victim.uuid]?.hp !== 0 ||
            hurt?.tar_id !== victim.uuid ||
            !(hurt.hp_change < 0)
        )
            return false
        const roster = run.team_elements,
            selected = roster?.roster?.filter(
                (row) =>
                    row.slot === actor.slot &&
                    row.source_guid === actor.source_guid &&
                    row.config_id === actor.config_id,
            )
        if (
            !uint(run.generation) ||
            !uint(run.duel_id) ||
            roster?.version !== 1 ||
            roster.ownerId !== c.state.player.basic_info.id ||
            roster.generation !== run.generation ||
            roster.duelId !== run.duel_id ||
            selected?.length !== 1
        ) {
            diagnose('unproven-admitted-owner')
            return false
        }
        const old = run.accepted_kill_events ?? {
            version: 1,
            generation: run.generation,
            duelId: run.duel_id,
            ownerId: roster.ownerId,
            byTarget: {},
        }
        if (
            !object(old) ||
            old.version !== 1 ||
            old.generation !== run.generation ||
            old.duelId !== run.duel_id ||
            old.ownerId !== roster.ownerId ||
            !object(old.byTarget) ||
            Object.keys(old.byTarget).length > 8 ||
            Object.entries(old.byTarget).some(
                ([id, row]) => !object(row) || row.targetUuid !== id || run.actors[id]?.camp !== 2,
            )
        ) {
            diagnose('invalid-current-kill-ledger')
            return false
        }
        if (Object.hasOwn(old.byTarget, victim.uuid)) return false
        if (Object.keys(old.byTarget).length === 8) {
            diagnose('current-kill-roster-limit')
            return false
        }
        const batchMs = timestamp(evidence.batchTime),
            operation = timestamp(hurt.verify_info?.op_time),
            present = hurt.verify_info !== undefined && hurt.verify_info !== null,
            nativeMs = batchMs && operation && BigInt(operation) <= BigInt(batchMs) ? operation : null,
            timeSource = present
                ? nativeMs
                    ? 'native-operation'
                    : 'invalid-operation'
                : batchMs
                  ? 'client-batch'
                  : 'unknown'
        if (timeSource === 'invalid-operation') diagnose('invalid-operation-time')
        const row = {
            targetUuid: victim.uuid,
            targetConfigId: victim.config_id,
            actorUuid: actor.uuid,
            sourceUuid: hurt.from_id,
            sourcePetGuid: actor.source_guid,
            sourceConfigId: actor.config_id,
            damageIndex: hurt.dmg_inc_id ?? 0,
            nativeMs,
            batchMs,
            timeSource,
            segment:
                run.kill_time_segment === undefined
                    ? 0
                    : Number.isSafeInteger(run.kill_time_segment) &&
                        run.kill_time_segment >= 0 &&
                        run.kill_time_segment <= 0xffffffff
                      ? run.kill_time_segment
                      : null,
            paused: !!run.pause,
        }
        c.state.combat.npcDuel = {
            ...run,
            accepted_kill_events: { ...old, byTarget: { ...old.byTarget, [victim.uuid]: row } },
        }
        return true
    } catch {
        diagnose('kill-time-source-unavailable')
        return false
    }
}
