import { npcArenaDeadlineSeconds } from './npc-kibo-campaign-clock.js'
import { ErrorCode } from './error-codes.js'
import {
    arenaContext,
    arenaMillis,
    arenaActionMillis,
    arenaEffectiveEndSeconds,
    secondsToArenaMs,
} from './npc-kibo-time.js'
import { ensure } from './handlers/common.js'
import { pairs } from './battle.js'
import { arenaFeverInfo } from './npc-kibo-stage-buffs.js'
import { arenaScoreClockStart } from './npc-kibo-score.js'
export { advanceArenaScores } from './npc-kibo-score.js'

const timingCatalogs = new WeakMap()

export function arenaTiming(tables, duelId) {
    let catalog = timingCatalogs.get(tables)
    if (!catalog) {
        catalog = new Map()
        timingCatalogs.set(tables, catalog)
    }
    if (catalog.has(duelId)) return catalog.get(duelId)
    const duel = tables.find('kibo_duel', duelId),
        cost = pairs(duel.cost)
    const initial = cost.get(307),
        max = cost.get(305),
        interval = cost.get(306)
    ensure(
        initial >= 0 && max >= initial && interval > 0,
        'Arena action point configuration unavailable',
        ErrorCode.GameConfig,
    )
    const schedule = [
        { at: 0, interval },
        ...String(duel.costTime || '')
            .split('|')
            .filter(Boolean)
            .map((text) => {
                const [at, interval] = text.split('#').map(Number)
                ensure(at >= 0 && interval > 0, 'Invalid arena recovery schedule', ErrorCode.GameConfig)
                return { at, interval }
            }),
    ].sort((a, b) => a.at - b.at)
    const gcd = Number(tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_GCD')?.value)
    ensure(gcd >= 0, 'Arena global cooldown configuration unavailable', ErrorCode.GameConfig)
    const timing = Object.freeze({
        initial: initial * 100,
        max: max * 100,
        schedule: Object.freeze(schedule.map((row) => Object.freeze(row))),
        gcd,
    })
    catalog.set(duelId, timing)
    return timing
}

export function startArenaClock(c) {
    c = arenaContext(c)
    const battle = c.state.combat,
        run = battle.npcDuel,
        timing = arenaTiming(c.tables, run.duel_id)
    if (run.regular_started_at !== undefined) return
    const energy = { points: timing.initial, at: c.now }
    battle.npcDuel = {
        ...run,
        regular_started_at: c.now,
        action_started_at: c.now,
        end_at: c.now + Number(c.tables.find('kibo_duel', run.duel_id).time),
        ...arenaScoreClockStart(c.now),
        energy: { 1: { ...energy }, 2: { ...energy } },
        gcd_until: { 1: 0, 2: 0 },
    }
}

// Reuse the same table segments and active trainer effects for the HUD
// deadline and for integration between consecutive simulation boundaries.
function recoverySeconds(timing, run, camp, at, effects) {
    const start = secondsToArenaMs(run.action_started_at ?? run.regular_started_at)
    const segment = timing.schedule.findLast((row) => at - start > secondsToArenaMs(row.at)) ?? timing.schedule[0]
    let percent = 0
    for (const effect of effects ?? []) {
        if (
            effect.camp === camp &&
            effect.kind === 'interval_percent' &&
            effect.at_ms <= at &&
            effect.at_ms + effect.duration_ms > at
        )
            percent += effect.value
    }
    ensure(1 + percent > 0, 'Invalid arena action point recovery modifier', ErrorCode.GameConfig)
    return segment.interval * (1 + percent)
}

export function advanceArenaEnergy(c) {
    c = arenaContext(c)
    const battle = c.state.combat,
        run = battle?.npcDuel
    if (!run?.energy || run.pause || run.result) return false
    const effects = run.trainer_effects
    const to = Math.min(c.now, arenaEffectiveEndSeconds(c))
    if (!effects?.length && to <= run.energy[1].at && to <= run.energy[2].at) return false
    const timing = arenaTiming(c.tables, run.duel_id)
    const toMs = secondsToArenaMs(to)
    const anchor = secondsToArenaMs(run.action_started_at ?? run.regular_started_at)
    const energy = {}
    let changed = false
    for (const camp of [1, 2]) {
        const previous = run.energy[camp]
        if (to <= previous.at) {
            energy[camp] = previous
            continue
        }
        let points = previous.points,
            start = secondsToArenaMs(previous.at)
        // A normal frame crosses no boundary. Allocate a split list only
        // when the table interval changes or a trainer effect starts/ends.
        let cuts
        for (const segment of timing.schedule) {
            const at = anchor + secondsToArenaMs(segment.at)
            if (at > start && at < toMs) (cuts ??= []).push(at)
        }
        if (effects?.length) {
            for (const effect of effects) {
                if (effect.camp !== camp) continue
                const at = effect.at_ms,
                    end = at + effect.duration_ms
                if (at > start && at < toMs) (cuts ??= []).push(at)
                if (effect.duration_ms && end > start && end < toMs) (cuts ??= []).push(end)
            }
            cuts?.sort((a, b) => a - b)
        }
        const count = cuts?.length ?? 0
        for (let i = 0; i <= count; i++) {
            const end = i < count ? cuts[i] : toMs
            if (end <= start) continue
            const interval = recoverySeconds(timing, run, camp, (start + end) / 2, effects)
            points = Math.min(timing.max, points + (end - start) / (10 * interval))
            if (effects?.length)
                for (const effect of effects)
                    if (effect.camp === camp && effect.kind === 'points' && effect.at_ms === end)
                        points = Math.max(0, Math.min(timing.max, points + effect.value * 100))
            start = end
        }
        energy[camp] = { points, at: to }
        changed = true
    }
    const settled = secondsToArenaMs(Math.min(energy[1].at, energy[2].at))
    const pending = effects?.length
        ? effects.filter((effect) => effect.at_ms + (effect.duration_ms ?? 0) > settled)
        : effects
    if (changed || pending?.length !== effects?.length)
        battle.npcDuel = { ...run, energy, ...(effects?.length ? { trainer_effects: pending } : {}) }
    return changed
}

export function arenaCostStage(c) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    if (!run || run.regular_started_at === undefined || run.result) return false
    const elapsed = (run.pause?.server_at ?? c.now) - (run.action_started_at ?? run.regular_started_at)
    // Native UpdateRecoverSpeed uses battleTime > costTime[n][0]. The UI's
    // event7 selects costTime[0][1]; event6/in_speed_stage is separate Fever.
    const change = arenaTiming(c.tables, run.duel_id).schedule[1]
    return !!change && elapsed > change.at
}

export function publishArenaCostStage(c) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    if (
        !run ||
        c.state.multiCampaign?.arena_status !== 4 ||
        run.map_id !== c.state.world.map_id ||
        !run.entities_sent ||
        c.state.kiboDuelLoadingCompleteAt === undefined ||
        run.cost_stage_sent ||
        !arenaCostStage(c)
    )
        return
    // SyncCostInfo refreshes the current bar before the speed event.
    publishArenaEnergy(c)
    c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
        status: 4,
        status_endtime: npcArenaDeadlineSeconds(c, run.end_at),
        enter_type: 0,
        cost_change: true,
        ...arenaFeverInfo(c),
    })
    // Repeating true restarts native StartCostRecover. Replay only after an
    // entity/UI rebuild or through the explicit pause-resume snapshot.
    c.state.combat.npcDuel = { ...c.state.combat.npcDuel, cost_stage_sent: true }
}

// The server returns the outgoing partner to the slot that was played.
// Keep battle identities here: owned cards and trial cards use different
// source GUIDs on the wire, and neither formation nor entity order changes.
export function arenaCardOrder(run, incoming, outgoing) {
    const order =
        run.card_order ??
        Object.values(run.actors)
            .filter((actor) => actor.camp === 1)
            .map((actor) => actor.uuid)
    if (!outgoing || outgoing === '0') return order
    return order.map((id) => (id === incoming ? outgoing : id === outgoing ? incoming : id))
}

// A new scene proxy must restore the same attempt on login and 9510.
export function arenaEntryStatus(c) {
    const phase = c.state.multiCampaign.arena_status
    const run = c.state.combat?.npcDuel
    const deadline = run?.result ? run.exit_at : (run?.end_at ?? run?.first_until)
    return {
        // Rebuild entities before replaying a pending intro.
        status: phase === 6 ? 2 : phase,
        ...arenaFeverInfo(c),
        status_endtime:
            [3, 4].includes(phase) && !run?.result
                ? npcArenaDeadlineSeconds(c, phase === 3 ? run.first_until : run.end_at)
                : String(Math.ceil(deadline ?? c.now)),
        enter_type: 0,
    }
}
export function arenaEntryHand(state, guids) {
    return state.combat?.npcDuel?.regular_started_at !== undefined ? arenaHand(state) : { pet_guids: guids }
}

export function arenaHand(state) {
    const run = state.combat.npcDuel
    // 11804 precedes the movie's delayed 11811. Preview the swap without
    // committing a roster change if the deployment is cancelled.
    const pending = run.summon_perform
    const order = arenaCardOrder(run, pending?.actor_uuid, pending?.replacement)
    const pet_guids = []
    for (const id of order) {
        if (id === pending?.actor_uuid || (run.in_fight[id] && id !== pending?.replacement)) continue
        if (state.combat.entities[id]?.hp > 0) pet_guids.push(run.actors[id].source_guid)
    }
    return { pet_guids, global_cd_endtime: String(run.gcd_until?.[1] ?? 0) }
}

// 11804 replaces the entire hand and restarts the client card refresh.
// Publish at the transition itself, not from a per-frame roster scan.
export function publishArenaHand(c, { afterDeath = false } = {}) {
    const run = c.state.combat.npcDuel
    const hand = arenaHand(c.state)
    if (afterDeath) {
        // The death snapshot carries the live deadline, or the current
        // time if a previous summon has expired. Never grant a new GCD.
        const until = run.gcd_until?.[1]
        if (until) hand.global_cd_endtime = String(Math.max(until, arenaActionMillis(c)))
        c.push('SCProtoKiboDuelArenaCardInfoSync', hand)
    } else c.pushBefore('SCProtoKiboDuelArenaCardInfoSync', hand)
    if (!run.hand_sent) c.state.combat.npcDuel = { ...run, hand_sent: true }
}

export function publishArenaEnergy(c, force = true, nextRecoverMs) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel,
        timing = arenaTiming(c.tables, run.duel_id)
    if (!run.energy) return
    const current = Math.floor(run.energy[1].points + 1e-7)
    // Current StartCostRecover drives the fill locally each frame. Only
    // integer boundaries need passive correction; action/pause snapshots
    // preserve their fractional authority. Repeated fractions restart its
    // 350ms CostInit animation and are not required after the first debit.
    const whole = `${Math.floor(current / 100)}:${timing.max}`
    if (!force && run.energy_sent_whole === whole) return
    if (current < timing.max && nextRecoverMs === undefined) {
        const now = arenaActionMillis(c)
        nextRecoverMs = now + secondsToArenaMs(recoverySeconds(timing, run, 1, now, run.trainer_effects))
    }
    c.pushBefore('SCProtoKiboDuelArenaActionPointSync', {
        current_points: current,
        max_points: timing.max,
        next_recover_time: String(current >= timing.max ? 0 : nextRecoverMs),
    })
    c.state.combat.npcDuel = {
        ...c.state.combat.npcDuel,
        energy_sent_whole: whole,
    }
}

export function consumeArenaPoint(c, camp, { first = false } = {}) {
    c = arenaContext(c)
    advanceArenaEnergy(c)
    const battle = c.state.combat,
        run = battle.npcDuel,
        timing = arenaTiming(c.tables, run.duel_id)
    // A guide pauses the world while waiting for the player's deployment ACK.
    // It does not make that input invalid or allow NPC simulation to advance.
    ensure(!run.pause || camp === 1, 'Arena is paused', ErrorCode.PlayerInPause)
    const now = arenaActionMillis(c)
    ensure(
        run.energy?.[camp].points >= 100 - 1e-7,
        'Not enough arena action points',
        ErrorCode.KiboDuelArenaPointNotEnough,
    )
    if (!first)
        ensure(now >= (run.gcd_until?.[camp] ?? 0), 'Arena summon is cooling down', ErrorCode.KiboDuelArenaGlobalCd)
    battle.npcDuel = {
        ...run,
        energy: { ...run.energy, [camp]: { ...run.energy[camp], points: Math.max(0, run.energy[camp].points - 100) } },
        ...(first ? {} : { gcd_until: { ...run.gcd_until, [camp]: now + timing.gcd } }),
    }
}
