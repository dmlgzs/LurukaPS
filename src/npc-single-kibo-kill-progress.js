import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/npc-single-kibo-kill-policy.json' with { type: 'json' }
import { naturalNpcConditionSettlement } from './npc-duel-condition-progress.js'
import { arenaOutcomeTime } from './npc-kibo-outcome-time.js'

const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[npc-single-kibo-kill] ' + JSON.stringify({ reason, action: 'skip-unproven-statistic' }))
    } catch {}
}
const enabled = () =>
    policy.version === 1 &&
    policy.enabled === true &&
    policy.origin === 'LOCAL' &&
    policy.officiallyVerified === false &&
    policy.condition === 15065 &&
    policy.requiredKills === 8 &&
    policy.source === 'accepted-hp-statistics-per-runtime-pet-at-natural-npc-settlement' &&
    policy.backfill === false
function progress(state) {
    const saved = state.npcSingleKiboKillProgress
    if (saved === undefined) return { version: 1, peak: 0 }
    if (!object(saved) || saved.version !== 1 || !uint(saved.peak) || saved.peak > policy.requiredKills) {
        diagnose('invalid-committed-peak')
        return null
    }
    return saved
}
export function npcSingleKiboKillRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 1 &&
        tokens[0] === 15065 &&
        tables.find('common_condition', 15065)?.name === 'KiboDuelKillAllInOne'
    )
}
export function npcSingleKiboKillValue(tables, state, tokens) {
    if (!npcSingleKiboKillRule(tables, tokens)) return null
    const saved = progress(state)
    return saved ? Number(saved.peak >= policy.requiredKills) : null
}
// Existing accepted HP statistics resolve child sources to a runtime pet and
// increment kills only for positive HP -> zero against the opposite camp.
export function recordNpcSingleKiboKill(c, duel, outcome) {
    if (!enabled() || !naturalNpcConditionSettlement(c, outcome)) return false
    try {
        const run = c.state.combat.npcDuel,
            timing = arenaOutcomeTime(c, outcome),
            roster = run.team_elements,
            actors = Object.values(run.actors),
            own = actors.filter((a) => a.camp === 1),
            enemies = actors.filter((a) => a.camp === 2)
        if (run.singleKiboKillReceipt !== undefined) return false
        if (
            !timing.known ||
            !uint(run.generation) ||
            !run.generation ||
            duel.id !== run.duel_id ||
            !object(roster) ||
            roster.version !== 1 ||
            roster.generation !== run.generation ||
            roster.duelId !== duel.id ||
            roster.ownerId !== c.state.player.basic_info.id ||
            !Array.isArray(roster.roster) ||
            own.length !== roster.roster.length ||
            own.length < 1 ||
            own.length > 8 ||
            enemies.length !== policy.requiredKills ||
            new Set(own.map((a) => a.uuid)).size !== own.length ||
            new Set(own.map((a) => a.slot)).size !== own.length
        ) {
            diagnose('unverifiable-match-roster')
            return false
        }
        const dead = enemies.filter(
            (a) => Object.hasOwn(run.dead, a.uuid) && c.state.combat.entities[a.uuid]?.hp === 0,
        ).length
        let peak = 0,
            killer,
            total = 0
        for (const actor of own) {
            const row = roster.roster.filter(
                    (r) =>
                        r.slot === actor.slot && r.source_guid === actor.source_guid && r.config_id === actor.config_id,
                ),
                count = run.statistics?.[actor.uuid]?.kill ?? 0
            if (row.length !== 1 || !c.tables.find('pet', actor.config_id) || !uint(count) || count > dead) {
                diagnose('invalid-accepted-kill-source')
                return false
            }
            total += count
            if (count > peak) {
                peak = count
                killer = actor.uuid
            }
        }
        if (total > dead) {
            diagnose('kills-exceed-defeated-enemies')
            return false
        }
        const old = progress(c.state)
        if (!old) return false
        c.state.combat.npcDuel = {
            ...run,
            singleKiboKillReceipt: {
                version: 1,
                generation: run.generation,
                duelId: duel.id,
                atMs: timing.atMs,
                peak,
                ...(killer ? { actor: killer } : {}),
            },
        }
        if (peak <= old.peak) return false
        markAchievementSource(c.state, 'npc-single-kibo-kill')
        c.state.npcSingleKiboKillProgress = { ...old, peak }
        return true
    } catch {
        diagnose('accepted-kill-source-unavailable')
        return false
    }
}
