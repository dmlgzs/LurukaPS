import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Client skill timelines use60fps. This is our scheduling resolution, not a
// claim about the official backend's update rate.
export const ARENA_TICK_HZ = 60
export const ARENA_TIMER_MS = Math.floor(1000 / ARENA_TICK_HZ)
export const secondsToArenaMs = (seconds) => Math.round(seconds * 1000)

export function arenaMillis(c) {
    const value = c.arena_now_ms ?? secondsToArenaMs(c.now)
    ensure(Number.isSafeInteger(value) && value >= 0, 'Arena millisecond clock unavailable', ErrorCode.InvalidTime)
    return value
}

// UI confirmations can arrive while a guide freezes world simulation. New
// gameplay deadlines use that frozen instant; network evidence keeps wall time.
export function arenaActionMillis(c) {
    const pause = c.state.combat?.npcDuel?.pause
    return pause ? secondsToArenaMs(pause.server_at) : arenaMillis(c)
}

// A checkpoint is the part of an overlapping pause already applied to entity
// deadlines. Keeping it separate from world pause's start preserves AP/GCD time.
export function arenaPauseAnchorMillis(run) {
    const starts = []
    if (run.pause) starts.push(secondsToArenaMs(run.pause.server_at))
    if (run.summon_perform?.paused) starts.push(run.summon_perform.pause_started_ms)
    if (!starts.length) return null
    const checkpoint = run.clock_pause_checkpoint_ms ?? 0
    ensure(
        [...starts, checkpoint].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Invalid arena pause anchor',
        ErrorCode.GameConfig,
    )
    return Math.max(Math.min(...starts), checkpoint)
}

export function arenaSimulationMillis(c) {
    return arenaPauseAnchorMillis(c.state.combat?.npcDuel ?? {}) ?? arenaMillis(c)
}

export function arenaEffectiveEndSeconds(c) {
    const run = c.state.combat?.npcDuel
    const anchor = run && arenaPauseAnchorMillis(run)
    return run?.end_at + (anchor === null || anchor === undefined ? 0 : Math.max(0, arenaMillis(c) - anchor) / 1000)
}

export function arenaContext(c) {
    if (c.arena_clock_context || c.arena_now_ms === undefined) return c
    return { ...c, now: arenaMillis(c) / 1000, arena_clock_context: true }
}
