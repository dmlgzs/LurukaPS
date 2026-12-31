import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Current pageEditBirthday.Month2DayMap includes February29 and no year.
const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const validDate = (date) =>
    date &&
    typeof date === 'object' &&
    !Array.isArray(date) &&
    Number.isInteger(date.month) &&
    date.month >= 1 &&
    date.month <= 12 &&
    Number.isInteger(date.day) &&
    date.day >= 1 &&
    date.day <= days[date.month - 1]

// LOCAL: keep 1.0 dates private until the owner explicitly opts in.
// 1.1 defaults an absent "show" to true. Do not change old saves on login.
export function ownerCard(basic) {
    const date = basic?.birthday
    if (!date?.month || !date.day || typeof date.show === 'boolean') return basic
    return { ...basic, birthday: { ...date, show: false } }
}

export function cardBirthday(date) {
    if (!validDate(date)) return undefined
    return date.show === true ? { month: date.month, day: date.day, show: true } : { show: false }
}

export function setBirthdayVisibility(state, show) {
    const basic = state.player.basic_info
    const date = basic.birthday
    ensure(validDate(date), 'Birthday has not been selected', ErrorCode.BirthdayDateInvald)
    if (date.show !== show) basic.birthday = { month: date.month, day: date.day, show }
}

export function setPlayerBirthday(state, request) {
    ensure(validDate(request), 'Invalid birthday date', ErrorCode.BirthdayDateInvald)
    const basic = state.player.basic_info,
        previous = basic.birthday
    ensure(
        previous == null || (typeof previous === 'object' && !Array.isArray(previous)),
        'Saved birthday is malformed',
        ErrorCode.GameConfig,
    )
    const empty = previous == null || Object.keys(previous).length === 0
    ensure(empty || validDate(previous), 'Saved birthday date is malformed', ErrorCode.GameConfig)
    if (!empty) {
        // Preserve even a legacy January1: its value alone cannot distinguish
        // an old seed default from a genuine user selection. Exact retries are
        // harmless; another date is not a second birthday-selection session.
        ensure(
            previous.month === request.month && previous.day === request.day,
            'Birthday is already selected',
            ErrorCode.BirthdayNotChange,
        )
        return false
    }
    basic.birthday = { month: request.month, day: request.day }
    return true
}
