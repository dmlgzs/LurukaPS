import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// 10709 FightStart CSFightInfo{objs: ObjGroupKey[], obj_keys: ObjKey[]}
//   -> SCFightInfo{battle_id, objs: FObjInfo[], obj_keys, fightStart, ai_player_id}.
//
// The client sends this from ReqTaskFightStart(taskId, nodeId, objId, objIds,
// index). Task enemy groups are resolvable (task-enemy-groups.js), but the
// server has no FightInfo builder for enemy stats, skills, buffs, movement or
// the battle id space, so it cannot produce the SCFightInfo the client waits on.
// The handler validates the identifiers and refuses rather than sending an
// empty fight the client would enter.
const MAX_GROUPS = 64
const MAX_KEYS = 256

function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}

export function registerFightStart(on) {
    on('FightStart', (c, r) => {
        const groups = r.objs ?? [],
            keys = r.obj_keys ?? []
        ensure(Array.isArray(groups) && groups.length <= MAX_GROUPS, 'Too many fight groups')
        ensure(Array.isArray(keys) && keys.length <= MAX_KEYS, 'Too many fight object keys')
        for (const group of groups) {
            ensure(group && typeof group === 'object', 'Invalid fight group')
            for (const field of ['obj_id', 'battle_group_id', 'task_id', 'group_type'])
                uint(group[field] ?? 0, `fight group ${field}`)
        }
        for (const key of keys) {
            ensure(key && typeof key === 'object', 'Invalid fight object key')
            for (const field of ['obj_id', 'obj_index', 'group_id', 'task_id'])
                uint(key[field] ?? 0, `fight key ${field}`)
        }
        ensure(false, 'FightInfo actor construction is not modeled', ErrorCode.FunctionClosed)
    })
}
