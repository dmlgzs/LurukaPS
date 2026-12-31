import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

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
    let raw
    if (wire) raw = wire - 1
    else {
        // Current InitDefaultWorldTimeAgent reads ConstType.WORLD_DEFAULT_TIME
        // directly (1500 in these tables), not the different WORLD_TIME key.
        const rows = tables?.get('game').filter((row) => row.title === 'WORLD_DEFAULT_TIME')
        raw = rows?.length === 1 ? Number(rows[0].value) : NaN
        ensure(
            Number.isInteger(raw) && raw >= -0x80000000 && raw <= 0x7fffffff,
            'Default world time configuration is unavailable',
            ErrorCode.GameConfig,
        )
    }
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
