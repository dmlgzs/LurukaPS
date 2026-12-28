import { readDraftField } from './query-draft.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// v5 combat requests may borrow an immutable receipt directory. Detach only
// this scalar counter map on its first write, never the whole player state.
export function mutableTaskEvents(state) {
    const previous = readDraftField(state, 'taskEvents')
    ensure(
        previous == null || (typeof previous === 'object' && !Array.isArray(previous)),
        'Task event counter directory is malformed',
        ErrorCode.GameConfig,
    )
    if (!previous || !Object.isExtensible(previous) || Object.isFrozen(previous))
        return (state.taskEvents = { ...previous })
    return state.taskEvents
}
