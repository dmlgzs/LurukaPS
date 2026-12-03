import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { teachingDuelRecordComplete } from './duel-teaching-progress.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const catalogues = new WeakMap()
const equivalent = (row) => [1, 2].includes(row.sex) && row.leadgroup > 0
function members(tables, group) {
    ensure(positive(group), 'Invalid teaching reward group', ErrorCode.GameConfig)
    let groups = catalogues.get(tables)
    if (!groups) catalogues.set(tables, (groups = new Map()))
    if (groups.has(group)) return groups.get(group)
    const all = tables.get('train_task'),
        rows = all.filter((row) => row.groupType === group),
        units = new Map(),
        seen = new Set()
    ensure(rows.length > 0, 'Teaching reward group has no configured courses', ErrorCode.TrainTaskConfNone)
    const valid = (row) => {
        ensure(
            positive(row.taskid) &&
                positive(row.dungeonId) &&
                Number.isSafeInteger(row.sex) &&
                Number.isSafeInteger(row.leadgroup),
            'Malformed teaching completion member',
            ErrorCode.GameConfig,
        )
    }
    for (const row of rows) {
        valid(row)
        ensure(!seen.has(row.taskid), 'Duplicate teaching task identity', ErrorCode.GameConfig)
        seen.add(row.taskid)
        const key = equivalent(row) ? `lead:${row.leadgroup}` : `task:${row.taskid}`
        if (units.has(key)) continue
        const siblings = equivalent(row)
            ? all.filter((other) => equivalent(other) && other.leadgroup === row.leadgroup)
            : [row]
        const ids = new Set()
        for (const sibling of siblings) {
            valid(sibling)
            ensure(!ids.has(sibling.taskid), 'Duplicate equivalent teaching identity', ErrorCode.GameConfig)
            ids.add(sibling.taskid)
        }
        units.set(key, siblings)
    }
    const result = [...units.values()]
    groups.set(group, result)
    return result
}
export function teachingGroupSize(tables, group) {
    return members(tables, group).length
}
export function teachingGroupCompleted(tables, state, group) {
    const explicit = state.teachingRecords ?? [],
        records = state.kiboDuelRecords ?? {}
    ensure(
        Array.isArray(explicit) && explicit.every(positive) && object(records),
        'Malformed teaching completion sources',
        ErrorCode.GameConfig,
    )
    const completed = new Set(explicit)
    // Current getIsTrainTaskCompleted0601b7cf includes equivalent gender
    // courses. PassLevelByGroup0601b7df counts that equivalence class once.
    return members(tables, group).filter(
        (siblings) =>
            siblings.some((row) => completed.has(row.taskid)) ||
            siblings.some((row) => teachingDuelRecordComplete(records[row.dungeonId], row.dungeonId)),
    ).length
}
