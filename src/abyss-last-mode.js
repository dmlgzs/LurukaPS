import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function lastAbyssChallengeMode(state) {
    // A retained active run proves its mode. Unordered old level records do
    // not prove which mode was played last; keep the client's unknown0 then.
    const mode = state.abyss?.lastChallengeMode ?? state.abyssRun?.mode ?? 0
    ensure([0, 1, 2, 3].includes(mode), 'Invalid saved last abyss challenge mode', ErrorCode.GameConfig)
    return mode
}

export function recordLastAbyssChallengeMode(state, mode) {
    ensure([1, 2, 3].includes(mode), 'Invalid accepted abyss challenge mode', ErrorCode.GameConfig)
    const data = (state.abyss ??= { modes: {} })
    data.lastChallengeMode = mode
}
