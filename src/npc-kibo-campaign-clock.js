import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { arenaMillis, arenaPauseAnchorMillis, secondsToArenaMs } from './npc-kibo-time.js'

// ModuleKiboArenaScore0601d738 and InitPick0601d76c subtract this campaign
// clock directly from11800. Client Advance does not subtract totalPausedMs.
export function npcArenaClockSnapshot(c) {
    const run = c.state.combat?.npcDuel,
        campaign = c.state.multiCampaign
    if (!run || run.map_id !== c.state.world.map_id || campaign?.duel_id !== run.duel_id) return null
    ensure([2, 3, 4, 5, 6, 7].includes(campaign.arena_status), 'Invalid NPC clock phase', ErrorCode.GameConfig)
    const anchor = arenaPauseAnchorMillis(run)
    const sync = arenaMillis(c),
        paused = [3, 4].includes(campaign.arena_status) && anchor !== null,
        total = run.clock_total_paused_ms ?? 0,
        current = (paused ? anchor : sync) - total
    ensure(
        [current, total].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Invalid saved NPC campaign clock',
        ErrorCode.GameConfig,
    )
    return {
        name: 'campaign',
        sync_time_ms: String(sync),
        now_ms: String(current),
        total_paused_ms: String(total),
        paused,
    }
}

// Internal entity/deadline clocks are translated on pause release. Project
// both clock and phase3/4 UI deadline back to the same continuous wire domain.
export function npcArenaDeadlineSeconds(c, seconds) {
    const total = c.state.combat?.npcDuel?.clock_total_paused_ms ?? 0,
        value = secondsToArenaMs(seconds) - total
    ensure(
        Number.isSafeInteger(total) && total >= 0 && Number.isSafeInteger(value) && value >= 0,
        'Invalid NPC campaign deadline projection',
        ErrorCode.GameConfig,
    )
    return String(Math.ceil(value / 1000))
}

// The 22 observed NPC openings report a loading deadline 90 seconds
// after the whole-second entry clock. This is a presentation timestamp,
// never a battle timeout or a reason to end a match.
export function npcArenaLoadingStatus(c) {
    const run = c.state.combat.npcDuel
    const start = run.load_started_ms ?? secondsToArenaMs(Number(run.start_time))
    ensure(Number.isSafeInteger(start) && start >= 0, 'Invalid NPC loading clock', ErrorCode.GameConfig)
    return {
        status: 1,
        status_endtime: String(Math.floor(start / 1000) + 90),
        status_elapsed_time: String(Math.max(0, arenaMillis(c) - start)),
        enter_type: 0,
    }
}

export function publishNpcArenaClock(c) {
    const snapshot = npcArenaClockSnapshot(c)
    if (snapshot) c.pushBefore('SCProtoPausableClockSync', snapshot)
}

// Only pauses actually observed by this runtime contribute. Old saves have
// no trustworthy complete pause history, so never reconstruct it from age.
export function npcArenaClockPauseTotal(run, nowMs) {
    const before = run.clock_total_paused_ms ?? 0,
        anchor = arenaPauseAnchorMillis(run),
        delta = anchor === null ? 0 : Math.max(0, nowMs - anchor),
        total = before + delta
    ensure(
        [before, delta, total].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Invalid NPC campaign pause duration',
        ErrorCode.GameConfig,
    )
    return total
}
