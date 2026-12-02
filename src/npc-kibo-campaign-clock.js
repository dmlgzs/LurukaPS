import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { arenaMillis, secondsToArenaMs } from './npc-kibo-time.js'

// ModuleKiboArenaScore0601d738 reads the named campaign clock. NPC arena
// deadlines are epoch seconds, unlike the abyss room-relative clock.
export function npcArenaClockSnapshot(c) {
    const run = c.state.combat?.npcDuel,
        campaign = c.state.multiCampaign
    if (!run || run.map_id !== c.state.world.map_id || campaign?.duel_id !== run.duel_id) return null
    ensure([2, 3, 4, 5, 6, 7].includes(campaign.arena_status), 'Invalid NPC clock phase', ErrorCode.GameConfig)
    const sync = arenaMillis(c),
        paused = [3, 4].includes(campaign.arena_status) && !!run.pause,
        current = paused ? secondsToArenaMs(run.pause.server_at) : sync,
        total = run.clock_total_paused_ms ?? 0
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

export function publishNpcArenaClock(c) {
    const snapshot = npcArenaClockSnapshot(c)
    if (snapshot) c.pushBefore('SCProtoPausableClockSync', snapshot)
}

// Only pauses actually observed by this runtime contribute. Old saves have
// no trustworthy complete pause history, so never reconstruct it from age.
export function npcArenaClockPauseTotal(run, nowMs) {
    const before = run.clock_total_paused_ms ?? 0,
        delta = run.pause ? Math.max(0, nowMs - secondsToArenaMs(run.pause.server_at)) : 0,
        total = before + delta
    ensure(
        [before, delta, total].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Invalid NPC campaign pause duration',
        ErrorCode.GameConfig,
    )
    return total
}
