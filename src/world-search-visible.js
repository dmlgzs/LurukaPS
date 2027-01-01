import { ErrorCode } from './error-codes.js'
import { worldCondition } from './handlers/world-objects.js'
import { isRebornDoorActivation } from './reborn-door-source.js'

export function worldSearchVisible(row, record, state, { ignoreCompletion = false, tables } = {}) {
    if (record?.active === false || (record?.active === undefined && row.initStatus === 1)) return false
    if (
        !ignoreCompletion &&
        (record?.complete ?? !!row.initialCompleteState) &&
        !isRebornDoorActivation(tables, state, row, record)
    )
        return false
    try {
        return (
            worldCondition(row.appearCond, state, tables, row.cityId) &&
            (!row.disappearCond || !worldCondition(row.disappearCond, state, tables, row.cityId))
        )
    } catch (error) {
        // An unimplemented appearance rule must not reveal a hidden target.
        if (![ErrorCode.GameConfig, ErrorCode.FunctionClosed].includes(error.code)) throw error
        return false
    }
}
