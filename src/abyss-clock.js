import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function abyssRoomElapsed(run, now) {
    if (run.phase === 'ready') return 0
    if (run.phase === 'intro') return run.intro.elapsed_before
    if (['won', 'lost'].includes(run.phase)) return run.challenges[run.part_index].battle_time
    const end = run.phase === 'running' ? (run.clock_paused_at ?? now) : (run.end_time ?? now)
    ensure(
        [end, run.real_start_time].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Abyss clock anchor is malformed',
        ErrorCode.GameConfig,
    )
    return Math.max(0, end - run.real_start_time)
}

// Current PausableClockManager listens to9205 and BasePlayTimer uses the
// campaign clock. Room-relative milliseconds are a LOCAL clock epoch choice;
// the client interpolates from sync_time_ms, not from the host wall clock.
export function abyssClockSnapshot(state, now, { bootstrap = false } = {}) {
    const run = state.abyssRun
    if (!run || run.map_id !== state.world.map_id) return null
    ensure(
        ['ready', 'running', 'intro', 'won', 'lost'].includes(run.phase),
        'Abyss clock phase is malformed',
        ErrorCode.GameConfig,
    )
    const elapsed = bootstrap ? 0 : abyssRoomElapsed(run, now),
        totalPaused = run.clock_paused_seconds ?? 0
    ensure(
        [now, elapsed, totalPaused].every((value) => Number.isSafeInteger(value) && value >= 0) &&
            [now, elapsed, totalPaused].every((value) => Number.isSafeInteger(value * 1000)),
        'Abyss clock value is malformed',
        ErrorCode.GameConfig,
    )
    return {
        name: 'campaign',
        sync_time_ms: String(now * 1000),
        now_ms: String(elapsed * 1000),
        total_paused_ms: String(totalPaused * 1000),
        paused: bootstrap || run.phase !== 'running' || run.clock_paused_at !== undefined,
    }
}
export function publishAbyssClock(c, options) {
    const snapshot = abyssClockSnapshot(c.state, c.now, options)
    if (snapshot) c.push('SCProtoPausableClockSync', snapshot)
}
export function updateAbyssPause(c, request) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id) return false
    const stamp = String(request.game_time ?? '0'),
        previous = run.clock_last_report ?? '0'
    ensure(
        /^(0|[1-9][0-9]*)$/.test(previous) && BigInt(previous) <= 0xffffffffffffffffn,
        'Saved abyss pause timestamp is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        /^(0|[1-9][0-9]*)$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Abyss pause timestamp is malformed',
        ErrorCode.InvalidArgument,
    )
    if (
        stamp !== '0' &&
        (BigInt(stamp) < BigInt(previous) ||
            (stamp === previous && !!request.operate !== !!c.state.world.pause?.operate))
    ) {
        publishAbyssClock(c)
        return true
    }
    if (stamp !== '0') run.clock_last_report = stamp
    if (run.phase === 'running') {
        if (request.operate) run.clock_paused_at ??= c.now
        else if (run.clock_paused_at !== undefined) {
            const duration = Math.max(0, c.now - run.clock_paused_at)
            run.real_start_time += duration
            run.clock_paused_seconds = (run.clock_paused_seconds ?? 0) + duration
            delete run.clock_paused_at
        }
    }
    c.state.world.pause = { operate: !!request.operate, game_time: stamp, updated_at: c.now }
    publishAbyssClock(c)
    return true
}
