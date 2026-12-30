import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// 18051 TodoNoSense5: CSRepeatedUint32 -> cs.Rewards.
//
// The name and its neighbours (18049 SCProtoTodoNoSense4 -> cs.TodoNoSense3)
// are development placeholders; the client ships a TodoNoSense1 error code but
// no table, enum or state defines what these ids mean or which reward source
// they would claim. Validating the id list and then returning an empty Rewards
// would be an empty success, so the handler refuses.
const MAX_IDS = 64

export function registerTodoNoSense(on) {
    on('TodoNoSense5', (c, r) => {
        const ids = r.u32s ?? []
        ensure(Array.isArray(ids) && ids.length <= MAX_IDS, 'Too many todo ids')
        ensure(
            ids.every((id) => Number.isInteger(id) && id >= 0 && id <= 0xffffffff),
            'Invalid todo id',
        )
        ensure(false, 'TodoNoSense5 has no defined reward source', ErrorCode.FunctionClosed)
    })
}
