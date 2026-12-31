import { isHomeMap } from './home-formation.js'
import { worldTimeOfDay } from './world-time.js'
import policy from '../configs/home-time-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// HomeTimeAgent advances the clock from the two wire fields. The server
// keeps the original pair across visits rather than ticking in the background.
const dayTimeMax = 2400
const validTime = (value) => Number.isInteger(value) && value >= 1 && value <= dayTimeMax
const validBase = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff

export function initializeHomeClock(tables, state, now) {
    const home = state.home
    if (home.clock) return
    const time = worldTimeOfDay(tables, policy.inheritWorldTimeOnFirstSync ? state : {})
    home.clock = { home_time: (Math.trunc(time) % dayTimeMax) + 1, home_time_base: now }
}

export function capturedHomeClock(syncs) {
    const latest = syncs.findLast((row) => validTime(row.home_time) && validBase(row.home_time_base))
    if (latest) return { home_time: latest.home_time, home_time_base: latest.home_time_base }
}

export function setHomeTime(c, r) {
    // EnterHome currently admits only the owner. Check the actual scene
    // rather than accepting a client-supplied creator or base timestamp.
    ensure(
        isHomeMap(c.tables, c.state) && !c.state.sharedTeamRun,
        'Set home time in your own home',
        ErrorCode.PlayerNotInHome,
    )
    ensure(validTime(r.home_time), 'Invalid home time', ErrorCode.ReqParamsError)
    ensure(c.state.home && validBase(c.now), 'Invalid home clock state', ErrorCode.GameConfig)
    const clock = { home_time: r.home_time, home_time_base: c.now }
    c.state.home.clock = clock
    c.pushBefore('CSProtoHomeSync', clock)
    return {}
}
