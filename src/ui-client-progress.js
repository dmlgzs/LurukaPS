import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    nativeCount = (value) => uint(value) && value <= 0x7fffffff,
    object = (value) => !!value && typeof value === 'object' && !Array.isArray(value),
    names = new Map([
        [15073, 'PamiTalkEnd'],
        [15080, 'PlayerChangeSex'],
    ]),
    warned = new Set()
function diagnose(reason, playerId) {
    const key = reason + ':' + playerId
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[ui-client-progress] ' + JSON.stringify({ reason, playerId, action: 'preserve-optional-history' }),
        )
    } catch {
        /* Optional UI statistics must not interrupt the local action. */
    }
}
function condition(tables, key) {
    if (!names.has(key)) return false
    const row = tables.find('common_condition', key)
    return row?.name === names.get(key) && row.type === 1
}
function progress(state) {
    const saved = state.uiClientProgress,
        playerId = state.player?.basic_info?.id
    if (
        !uint(playerId) ||
        !playerId ||
        (saved !== undefined &&
            (!object(saved) ||
                saved.version !== 1 ||
                saved.playerId !== playerId ||
                !uint(saved.pamiEjections) ||
                !nativeCount(saved.sexSwitchPeak)))
    ) {
        diagnose('unverifiable-ui-client-history', playerId)
        return null
    }
    return saved ?? { version: 1, playerId, pamiEjections: 0, sexSwitchPeak: 0 }
}
export function uiClientRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[1] > 0 &&
        condition(tables, tokens[0]) &&
        (tokens[0] !== 15080 || nativeCount(tokens[1]))
    )
}
export function uiClientValue(tables, state, tokens) {
    if (!uiClientRule(tables, tokens)) return null
    const saved = progress(state)
    return saved ? saved[tokens[0] === 15073 ? 'pamiEjections' : 'sexSwitchPeak'] : null
}
export function recordUiClientBehaviour(c, request) {
    if (!names.has(request.key)) return false
    ensure(condition(c.tables, request.key), 'UI client condition configuration is unavailable', ErrorCode.GameConfig)
    ensure(
        Array.isArray(request.args) &&
            request.args.length === 1 &&
            (request.key === 15073 ? request.args[0] === 1 : nativeCount(request.args[0]) && request.args[0] > 0),
        'UI report does not match its current native producer',
        ErrorCode.InvalidArgument,
    )
    const saved = progress(c.state)
    if (!saved) return true
    const field = request.key === 15073 ? 'pamiEjections' : 'sexSwitchPeak',
        value =
            request.key === 15073
                ? Math.min(0xffffffff, saved.pamiEjections + 1)
                : Math.max(saved.sexSwitchPeak, request.args[0])
    // PageCustomPlayer resets its local count on open/close and reports that
    // running count, not a delta. A maximum never combines separate pages.
    if (value !== saved[field]) {
        markAchievementSource(c.state, 'ui-event')
        c.state.uiClientProgress = { ...saved, [field]: value }
    }
    return true
}
