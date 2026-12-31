import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { campaignReceiptMillis } from './solo-campaign-time.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0
// Old runs have whole seconds. Keep those fields for old readers and
// reconstruct only the precision that the save actually contains.
function millis(seconds, precise) {
    const value = precise ?? seconds * 1000
    ensure(uint(value) && Math.floor(value / 1000) === seconds, 'Abyss clock anchor is malformed', ErrorCode.GameConfig)
    return value
}

function pauseRoom(run, at) {
    if (run.clock_paused_at !== undefined) return
    run.clock_paused_at_ms = at
    run.clock_paused_at = Math.floor(at / 1000)
}

export function startAbyssRoomClock(c, elapsedMs = 0) {
    const run = c.state.abyssRun,
        at = campaignReceiptMillis(c)
    ensure(uint(at) && uint(elapsedMs) && at >= elapsedMs, 'Invalid abyss room clock', ErrorCode.GameConfig)
    run.real_start_ms = at - elapsedMs
    run.real_start_time = Math.floor(run.real_start_ms / 1000)
    delete run.clock_paused_at
    delete run.clock_paused_at_ms
    if (c.state.world.pause?.operate) pauseRoom(run, at)
}

export function abyssRoomMillis(run, at) {
    if (run.phase === 'ready') return 0
    if (run.phase === 'intro') return millis(run.intro.elapsed_before, run.intro.elapsed_before_ms)
    if (run.phase === 'won' || run.phase === 'lost')
        return millis(run.challenges[run.part_index].battle_time, run.clock_final_ms)
    const end = run.clock_paused_at === undefined ? at : millis(run.clock_paused_at, run.clock_paused_at_ms)
    ensure(uint(end), 'Invalid abyss clock time', ErrorCode.GameConfig)
    return Math.max(0, end - millis(run.real_start_time, run.real_start_ms))
}

export function abyssRoomElapsed(run, now, at = now * 1000) {
    return Math.floor(abyssRoomMillis(run, at) / 1000)
}

// Current PausableClockManager listens to9205 and BasePlayTimer uses the
// campaign clock. Room-relative milliseconds are a LOCAL clock epoch choice;
// the client interpolates from sync_time_ms, not from the host wall clock.
export function abyssClockSnapshot(state, now, { bootstrap = false, nowMs = now * 1000 } = {}) {
    const run = state.abyssRun
    if (!run || run.map_id !== state.world.map_id) return null
    ensure(
        ['ready', 'running', 'intro', 'won', 'lost'].includes(run.phase),
        'Abyss clock phase is malformed',
        ErrorCode.GameConfig,
    )
    const elapsed = bootstrap ? 0 : abyssRoomMillis(run, nowMs),
        totalPaused = millis(run.clock_paused_seconds ?? 0, run.clock_paused_ms)
    ensure(uint(nowMs) && uint(elapsed), 'Abyss clock value is malformed', ErrorCode.GameConfig)
    return {
        name: 'campaign',
        sync_time_ms: String(nowMs),
        now_ms: String(elapsed),
        total_paused_ms: String(totalPaused),
        paused: bootstrap || run.phase !== 'running' || run.clock_paused_at !== undefined,
    }
}
export function publishAbyssClock(c, options) {
    const snapshot = abyssClockSnapshot(c.state, c.now, {
        ...options,
        nowMs: c.arena_now_ms ?? campaignReceiptMillis(c),
    })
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
        const at = campaignReceiptMillis(c)
        if (request.operate) pauseRoom(run, at)
        else if (run.clock_paused_at !== undefined) {
            const duration = Math.max(0, at - millis(run.clock_paused_at, run.clock_paused_at_ms))
            run.real_start_ms = millis(run.real_start_time, run.real_start_ms) + duration
            run.real_start_time = Math.floor(run.real_start_ms / 1000)
            run.clock_paused_ms = millis(run.clock_paused_seconds ?? 0, run.clock_paused_ms) + duration
            run.clock_paused_seconds = Math.floor(run.clock_paused_ms / 1000)
            delete run.clock_paused_at
            delete run.clock_paused_at_ms
        }
    }
    c.state.world.pause = { operate: !!request.operate, game_time: stamp, updated_at: c.now }
    publishAbyssClock(c)
    return true
}
