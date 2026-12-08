import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const ms = (c) => c.arena_now_ms ?? c.now * 1000
const uint = (n) => Number.isSafeInteger(n) && n >= 0
export function cultPausedMillis(run, at) {
    const total = run.clock_paused_ms ?? 0,
        from = run.clock_paused_at_ms
    ensure(
        uint(total) && (from === undefined || uint(from)),
        'Cultivation pause clock is malformed',
        ErrorCode.GameConfig,
    )
    const value = total + (from === undefined ? 0 : Math.max(0, at - from))
    ensure(uint(value), 'Cultivation pause total overflow', ErrorCode.GameConfig)
    return value
}
export function cultElapsedMillis(run, at) {
    if (!run.real_start_time) return 0
    const start = run.clock_battle_start_ms ?? run.real_start_time * 1000,
        base = run.clock_battle_pause_ms ?? 0,
        end = run.end_time ? run.end_time * 1000 : at
    ensure(
        uint(start) && uint(base) && base <= start && uint(end),
        'Cultivation battle clock is malformed',
        ErrorCode.GameConfig,
    )
    return Math.max(0, end - start - Math.max(0, cultPausedMillis(run, end) - base))
}
export function startCultClock(c, run) {
    run.clock_battle_start_ms = ms(c)
    run.clock_battle_pause_ms = cultPausedMillis(run, ms(c))
}
export function cultClockSnapshot(state, now, nowMs = now * 1000) {
    const run = state.cultTrial
    if (!run || run.map_id !== state.world.map_id || ![2, 3, 4].includes(run.status)) return null
    ensure(uint(nowMs), 'Cultivation clock anchor is invalid', ErrorCode.GameConfig)
    const at = run.end_time ? run.end_time * 1000 : nowMs,
        total = cultPausedMillis(run, at)
    ensure(uint(total) && total <= at, 'Cultivation pause total is invalid', ErrorCode.GameConfig)
    return {
        name: 'campaign',
        sync_time_ms: String(nowMs),
        now_ms: String(at - total),
        total_paused_ms: String(total),
        paused: !!run.end_time || run.clock_paused_at_ms !== undefined,
    }
}
export function publishCultClock(c) {
    const value = cultClockSnapshot(c.state, c.now, ms(c))
    if (value) (c.pushBefore ?? c.push)('SCProtoPausableClockSync', value)
}
export function updateCultPause(c, request) {
    const run = c.state.cultTrial
    if (!run || run.map_id !== c.state.world.map_id) return false
    const stamp = String(request.game_time ?? '0'),
        previous = run.clock_last_report ?? '0'
    ensure(
        /^(0|[1-9]\d*)$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Invalid cultivation pause timestamp',
        ErrorCode.InvalidArgument,
    )
    ensure(
        /^(0|[1-9]\d*)$/.test(previous) && BigInt(previous) <= 0xffffffffffffffffn,
        'Saved cultivation pause timestamp is malformed',
        ErrorCode.GameConfig,
    )
    if (
        stamp !== '0' &&
        (BigInt(stamp) < BigInt(previous) ||
            (stamp === previous && !!request.operate !== !!c.state.world.pause?.operate))
    ) {
        publishCultClock(c)
        return true
    }
    const at = ms(c)
    if (!run.end_time) {
        if (request.operate) run.clock_paused_at_ms ??= at
        else {
            run.clock_paused_ms = cultPausedMillis(run, at)
            delete run.clock_paused_at_ms
        }
    }
    run.clock_last_report = stamp
    run.elapsed_seconds = Math.trunc(cultElapsedMillis(run, at) / 1000)
    c.state.world.pause = { operate: !!request.operate, game_time: stamp, updated_at: c.now }
    publishCultClock(c)
    return true
}
