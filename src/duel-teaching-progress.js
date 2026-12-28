import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const catalogues = new WeakMap()

function catalogue(tables) {
    if (!catalogues.has(tables)) {
        const rows = tables.get('train_task').filter((row) => row.groupType === 3)
        ensure(rows.length > 0, 'No current duel teaching members are configured', ErrorCode.FunctionClosed)
        const tasks = new Set(),
            duels = new Set()
        for (const row of rows) {
            ensure(
                positive(row.taskid) && positive(row.dungeonId) && !tasks.has(row.taskid) && !duels.has(row.dungeonId),
                'Invalid duel teaching member identity',
                ErrorCode.GameConfig,
            )
            const duel = tables.find('kibo_duel', row.dungeonId),
                dungeon = duel && tables.find('dungeon', duel.dungeonId)
            ensure(duel && dungeon, 'Duel teaching route is unavailable', ErrorCode.DungeonConfNotExist)
            ensure(
                row.taskType === 2 && duel.duelMode === 1 && duel.type === 1 && dungeon.dungeonType === 400,
                'Duel teaching route requires another runtime model',
                ErrorCode.FunctionClosed,
            )
            // Current Native combines only sex1/2 entries with the same positive
            // leadgroup. The current duel category has no such equivalent pair.
            ensure(
                !([1, 2].includes(row.sex) && positive(row.leadgroup)),
                'Equivalent duel teaching variants require support',
                ErrorCode.FunctionClosed,
            )
            tasks.add(row.taskid)
            duels.add(row.dungeonId)
        }
        catalogues.set(
            tables,
            [...rows].sort((a, b) => a.taskid - b.taskid),
        )
    }
    return catalogues.get(tables)
}

function successfulRecord(record, duelId) {
    if (record === undefined) return false
    ensure(object(record) && record.id === duelId, 'Invalid duel teaching win record identity', ErrorCode.GameConfig)
    const time = record.success_time
    ensure(
        (typeof time === 'string' && /^\d+$/.test(time)) ||
            (typeof time === 'number' && Number.isSafeInteger(time) && time >= 0),
        'Invalid duel teaching success time',
        ErrorCode.GameConfig,
    )
    const value = BigInt(time)
    ensure(value >= 0n && value < 1n << 64n, 'Duel teaching success time is outside uint64', ErrorCode.GameConfig)
    // The current NPC producer writes this record only in its proven WIN leaf.
    // Entry, loss, surrender and a placeholder zero are not completion facts.
    return value > 0n
}
// The training-star reader uses the same sealed NPC win source. Do not turn
// an arbitrary dictionary key or a zero-time placeholder into a completion.
export { successfulRecord as teachingDuelRecordComplete }

function completion(tables, state) {
    const saved = (field, missing) => {
        const value = readDraftField(state, field)
        return value === undefined ? missing : value
    }
    const explicit = saved('teachingRecords', []),
        records = saved('kiboDuelRecords', {})
    ensure(
        Array.isArray(explicit) && explicit.every(positive) && object(records),
        'Invalid saved duel teaching completion sources',
        ErrorCode.GameConfig,
    )
    const completed = new Set(explicit)
    // Native IsTrainTaskCompletedDirectly0601b7d0 checks the explicit teaching
    // cache first, then the configured duel record. Restrict both to current
    // group3 members rather than arbitrary teaching IDs or NPC win totals.
    return catalogue(tables).map((row) => ({
        task_id: row.taskid,
        duel_id: row.dungeonId,
        complete: completed.has(row.taskid) || successfulRecord(records[row.dungeonId], row.dungeonId),
    }))
}

export function duelTeachingProgressRule(tables, tokens) {
    if (tokens?.length !== 2 || tokens[0] !== 15070 || !positive(tokens[1])) return false
    // The current target says ALL lessons; its threshold must agree with the
    // current category, not an enum value or a permanent four-ID whitelist.
    return tokens[1] === catalogue(tables).length
}

export function duelTeachingProgressValue(tables, state, tokens, facts = new Map()) {
    if (!duelTeachingProgressRule(tables, tokens)) return null
    if (!facts.has('duel-teaching-current'))
        facts.set('duel-teaching-current', completion(tables, state).filter((row) => row.complete).length)
    return facts.get('duel-teaching-current')
}

export function duelTeachingProgressSignature(tables, state) {
    return completion(tables, state)
        .map((row) => `${row.task_id}:${row.duel_id}:${Number(row.complete)}`)
        .join('|')
}
