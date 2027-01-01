import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const defaults = new WeakMap()

// A visibility pass can check hundreds of objects before the first clock
// report. Share only the table lookup, never an account's current time.
function defaultWorldTime(tables) {
    const rows = tables?.get('game')
    let cached = defaults.get(rows)
    if (!cached || cached.length !== rows.length) {
        const matches = rows?.filter((row) => row.title === 'WORLD_DEFAULT_TIME')
        ensure(matches?.length === 1, 'Default world time configuration is unavailable', ErrorCode.GameConfig)
        cached = { length: rows.length, row: matches[0] }
        defaults.set(rows, cached)
    }
    const raw = Number(cached.row.value)
    ensure(
        Number.isInteger(raw) && raw >= -0x80000000 && raw <= 0x7fffffff,
        'Default world time configuration is unavailable',
        ErrorCode.GameConfig,
    )
    return raw
}

function savedTime(state) {
    const world = state.world?.world_time,
        basic = state.player?.basic_info?.world_time
    ensure(
        [world, basic].every((value) => value === undefined || uint(value)),
        'Saved world time is malformed',
        ErrorCode.GameConfig,
    )
    return world || basic || 0
}

export function restoreWorldTimeProjection(state) {
    const value = savedTime(state)
    if (value) recordWorldTime(state, value)
}

export function recordWorldTime(state, value) {
    ensure(uint(value), 'Invalid world time', ErrorCode.ReqParamsError)
    // Current PlayerInfoData treats zero as absent. Midnight is positive1;
    // do not erase a retained clock or claim zero is a captured query request.
    if (!value) return false
    state.world.world_time = value
    state.player.basic_info.world_time = value
    return true
}

export function worldTimeOfDay(tables, state) {
    const wire = savedTime(state)
    const raw = wire ? wire - 1 : defaultWorldTime(tables)
    // Current TimeDefine.DAY_TIME_MAX=2400. RefreshHourAndDay normalizes a
    // float day, then floors raw/100; this is not seconds or integer hours.
    let time = Math.fround(raw)
    const days = Math.floor(Math.fround(time / 2400))
    time = Math.fround(time - Math.fround(days * 2400))
    if (time < 0) time = Math.fround(time + 2400)
    return time
}

export function currentWorldHour(tables, state) {
    return Math.floor(Math.fround(worldTimeOfDay(tables, state) / 100))
}
