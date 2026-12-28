import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/npc-fast-kill-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set(),
    maximum = 0xffffffffffffffffn
const enabled = () =>
    policy.version === 1 &&
    policy.origin === 'LOCAL' &&
    policy.officiallyVerified === false &&
    policy.approved === true &&
    policy.enabled === true &&
    policy.condition === 15067 &&
    policy.requiredKills === 3 &&
    policy.windowMs === 3000 &&
    policy.time === 'native-operation-or-missing-operation-client-batch' &&
    policy.pause === 'same-accepted-pause-segment-only' &&
    policy.backfill === false
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[npc-fast-kill] ' + JSON.stringify({ reason, action: 'preserve-combat-skip-unproven-time-window' }),
        )
    } catch {}
}
function progress(state) {
    const row = state.npcFastKillProgress
    if (row === undefined) return { version: 1, revision: 0, completed: false }
    if (!object(row) || row.version !== 1 || !uint(row.revision) || typeof row.completed !== 'boolean') {
        diagnose('invalid-committed-progress')
        return null
    }
    return row
}
function timestamp(value) {
    return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= maximum ? BigInt(value) : null
}
export function npcFastKillRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 1 &&
        tokens[0] === 15067 &&
        tables.find('common_condition', 15067)?.name === 'KiboDuelFastKill' &&
        tables.find('common_condition', 15067)?.type === 0
    )
}
export function npcFastKillValue(tables, state, tokens) {
    if (!npcFastKillRule(tables, tokens)) return null
    const row = progress(state)
    return row ? Number(row.completed) : null
}
export function recordNpcFastKill(c) {
    if (!enabled() || c.state.sharedTeamRun) return false
    try {
        const run = c.state.combat?.npcDuel,
            duel = c.tables.find('kibo_duel', run?.duel_id),
            saved = run?.accepted_kill_events,
            segment = run?.kill_time_segment === undefined ? 0 : run.kill_time_segment,
            old = progress(c.state)
        if (
            !old ||
            old.completed ||
            !run ||
            run.result ||
            run.pause ||
            run.map_id !== c.state.world.map_id ||
            c.state.multiCampaign?.arena_status !== 4 ||
            c.state.multiCampaign.duel_id !== run.duel_id ||
            duel?.type !== 1 ||
            duel.duelMode !== 1 ||
            !uint(segment) ||
            !object(saved) ||
            saved.version !== 1 ||
            saved.ownerId !== c.state.player.basic_info.id ||
            saved.generation !== run.generation ||
            saved.duelId !== run.duel_id ||
            !object(saved.byTarget) ||
            Object.keys(saved.byTarget).length > 8
        )
            return false
        const timed = []
        for (const [target, row] of Object.entries(saved.byTarget)) {
            if (!object(row) || row.segment !== segment || row.paused !== false) continue
            const victim = run.actors[target],
                actor = run.actors[row.actorUuid],
                batch = timestamp(row.batchMs),
                native = timestamp(row.nativeMs),
                time =
                    row.timeSource === 'native-operation'
                        ? native
                        : row.timeSource === 'client-batch' && row.nativeMs === null
                          ? batch
                          : null
            if (
                row.targetUuid !== target ||
                victim?.camp !== 2 ||
                victim.config_id !== row.targetConfigId ||
                actor?.camp !== 1 ||
                actor.source_guid !== row.sourcePetGuid ||
                actor.config_id !== row.sourceConfigId ||
                c.state.combat.entities[target]?.hp !== 0 ||
                time === null ||
                batch === null ||
                time > batch
            )
                continue
            timed.push({ target, time, timeSource: row.timeSource })
        }
        timed.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
        for (let index = 0; index + policy.requiredKills <= timed.length; index++) {
            const events = timed.slice(index, index + policy.requiredKills)
            if (events.at(-1).time - events[0].time > BigInt(policy.windowMs)) continue
            if (old.revision === 0xffffffff) {
                diagnose('progress-revision-exhausted')
                return false
            }
            markAchievementSource(c.state, 'npc-fast-kill')
            c.state.npcFastKillProgress = { ...old, revision: old.revision + 1, completed: true }
            c.state.combat.npcDuel = {
                ...run,
                fastKillReceipt: {
                    version: 1,
                    generation: run.generation,
                    duelId: run.duel_id,
                    segment,
                    events: events.map((row) => ({
                        target: row.target,
                        atMs: String(row.time),
                        timeSource: row.timeSource,
                    })),
                },
            }
            return true
        }
        return false
    } catch {
        diagnose('invalid-optional-time-facts')
        return false
    }
}
