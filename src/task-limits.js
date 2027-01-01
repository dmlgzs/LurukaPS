import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { taskIdIndex } from './task-id-index.js'
import { worldMapUnlocked } from './world-map-unlocks.js'

export const taskLimitKey = 1101
const definitions = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// TaskHelper.CheckLimitLockInfo reads per-task rows separately from the
// prerequisites for admitting a task. Only type 2 limits can be waived.
function limits(tables, id) {
    const config = tables.find('task', id)
    ensure(config, 'Unknown task limit owner', ErrorCode.TaskConfFail)
    if (![2, 10].includes(config.type) || !config.limitcondition_id) return null
    let catalog = definitions.get(tables)
    if (!catalog) definitions.set(tables, (catalog = new Map()))
    if (catalog.has(id)) return catalog.get(id)
    const hard = [],
        soft = []
    for (const key of String(config.limitcondition_id).split('|').map(Number)) {
        const row = positive(key) && tables.find('task_limitcondition', key)
        ensure(row && [1, 2].includes(row.limitType), 'Invalid task limit reference', ErrorCode.GameConfig)
        ensure(/^\d+(#\d+)+$/.test(row.limitCondition), 'Invalid task limit expression', ErrorCode.GameConfig)
        const args = row.limitCondition.split('#').map(Number)
        const [kind, target, expected] = args
        ensure([2004, 2007, 2554].includes(kind), 'Unsupported task limit condition', ErrorCode.FunctionClosed)
        ensure(
            positive(target) && (kind === 2554 ? args.length === 3 && [0, 1].includes(expected) : args.length === 2),
            'Malformed task limit condition',
            ErrorCode.GameConfig,
        )
        ;(row.limitType === 1 ? hard : soft).push({ key, args })
    }
    // LOCAL: the receipt survives reacceptance, but a changed soft rule
    // needs a new confirmation. Display order is not part of the rule.
    const result = { hard, soft, signature: JSON.stringify(soft.sort((a, b) => a.key - b.key)) }
    catalog.set(id, result)
    return result
}

function satisfied(tables, state, conditions) {
    return conditions.every(({ args: [kind, target, expected] }) => {
        if (kind === 2554) return worldMapUnlocked(tables, state, target, expected)
        if (kind === 2004) return state.player.basic_info.lv >= target
        return taskIdIndex(readDraftField(state, 'taskRecords'), true).has(target)
    })
}

function requestTask(request) {
    ensure(request.key === taskLimitKey, 'Unknown verification condition', ErrorCode.InvalidArgument)
    const args = request.args
    ensure(
        args?.length === 2 && positive(args[0]) && args[1] === 1,
        'Invalid task confirmation parameters',
        ErrorCode.InvalidArgument,
    )
    return args[0]
}

function confirmed(state, id, rule) {
    return !!rule?.soft.length && readDraftField(state, 'taskLimitConfirmations')?.[id] === rule.signature
}

// 9917 verifies an explicit acknowledgement, not natural completion of
// the prerequisite. The client checks the latter separately.
export function verifyClientCondition(c, request) {
    const id = requestTask(request)
    return { success: confirmed(c.state, id, limits(c.tables, id)) }
}

export function recordTaskLimit(c, request) {
    const id = requestTask(request)
    const rule = limits(c.tables, id)
    ensure(rule?.soft.length, 'Task has no confirmable soft limit', ErrorCode.InvalidArgument)
    ensure(
        taskIdIndex(readDraftField(c.state, 'tasks')).has(id),
        'Task limit owner is not active',
        ErrorCode.PlayerTaskNotFound,
    )
    ensure(satisfied(c.tables, c.state, rule.hard), 'Task hard limit is not satisfied', ErrorCode.TaskPreCondition)
    if (!confirmed(c.state, id, rule))
        c.state.taskLimitConfirmations = { ...readDraftField(c.state, 'taskLimitConfirmations'), [id]: rule.signature }
    return {}
}

export function requireTaskLimits(tables, state, id) {
    const rule = limits(tables, id)
    if (!rule) return
    ensure(
        satisfied(tables, state, rule.hard) && (confirmed(state, id, rule) || satisfied(tables, state, rule.soft)),
        'Task limit is not satisfied',
        ErrorCode.TaskPreCondition,
    )
}
