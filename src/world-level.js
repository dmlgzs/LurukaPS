import policy from '../configs/world-level-policy.json' with { type: 'json' }
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const models = new WeakMap()
ensure(
    policy.version === 1 &&
        policy.source === 'LOCAL' &&
        uint(policy.initialLevel) &&
        policy.initialLevel > 0 &&
        uint(policy.initialFree) &&
        policy.cooldownMinutes === 'game.WORLD_DIFFICULT_CD' &&
        policy.freeSet === 'one-per-new-task-maximum' &&
        typeof policy.freePreservesPaidTime === 'boolean',
    'Invalid global world level policy',
    ErrorCode.GameConfig,
)

// Global choice (9115), maximum unlocked (2009) and per-map difficulty
// (11400) are independent. Only the first two use world_difficulty.
function model(tables) {
    let index = models.get(tables)
    if (index) return index
    const levels = new Map(),
        tasks = new Map()
    let base = 1
    for (const row of tables.get('world_difficulty')) {
        ensure(
            uint(row.id) && row.id > 0 && uint(row.taskId) && !levels.has(row.id),
            'Invalid global difficulty unlock configuration',
            ErrorCode.GameConfig,
        )
        levels.set(row.id, row.taskId)
        if (row.taskId) tasks.set(row.taskId, Math.max(tasks.get(row.taskId) ?? 0, row.id))
        else base = Math.max(base, row.id)
    }
    index = { levels, tasks, base }
    models.set(tables, index)
    return index
}

export function taskWorldLevel(tables, state) {
    const { base, tasks } = model(tables)
    let maximum = base
    for (const record of readDraftField(state, 'taskRecords') ?? []) {
        if (record.count > 0) maximum = Math.max(maximum, tasks.get(record.task_id) ?? 0)
    }
    return maximum
}

function valid(saved, levels) {
    return (
        saved?.version === 1 &&
        saved.source === 'LOCAL' &&
        levels.has(saved.cur_level) &&
        uint(saved.free_set) &&
        uint(saved.set_time) &&
        uint(saved.max_seen) &&
        saved.max_seen > 0
    )
}

function payload({ cur_level, free_set, set_time }) {
    return { cur_level, free_set, set_time }
}

// The formula VM asks for this input only for a WorldLevel operand.
export function selectedWorldLevel(tables, state) {
    const saved = readDraftField(state, 'globalWorldLevel')
    if (saved === undefined) return policy.initialLevel
    ensure(valid(saved, model(tables).levels), 'Invalid global world level', ErrorCode.GameConfig)
    return saved.cur_level
}

export function worldLevelLogin(tables, state) {
    const { levels } = model(tables)
    const saved = readDraftField(state, 'globalWorldLevel')
    if (saved !== undefined && !valid(saved, levels)) {
        console.warn('[world-level] invalid selection, preserving ledger and omitting 9115')
        return null
    }
    const maximum = taskWorldLevel(tables, state)
    if (saved === undefined) {
        if (levels.get(policy.initialLevel) !== 0) {
            console.warn('[world-level] initial level unavailable, omitting 9115')
            return null
        }
        state.globalWorldLevel = {
            version: policy.version,
            source: policy.source,
            cur_level: policy.initialLevel,
            free_set: policy.initialFree,
            set_time: 0,
            max_seen: maximum,
        }
        return payload(state.globalWorldLevel)
    }
    // A newly observed login baseline is never an award for past progress.
    if (maximum > saved.max_seen) state.globalWorldLevel = { ...saved, max_seen: maximum }
    return payload(saved)
}

// Called once per accepted task transaction, including a multi-task skip.
export function publishWorldLevelUnlock(c, completed) {
    const { tasks, levels } = model(c.tables)
    if (!completed.some((id) => tasks.has(id))) return
    const saved = readDraftField(c.state, 'globalWorldLevel')
    if (!valid(saved, levels)) return
    const maximum = taskWorldLevel(c.tables, c.state)
    if (maximum <= saved.max_seen) return
    ensure(uint(saved.free_set + 1), 'Global level free allowance overflow', ErrorCode.GameConfig)
    const next = { ...saved, max_seen: maximum, free_set: saved.free_set + 1 }
    c.state.globalWorldLevel = next
    c.pushBefore('CSProtoWorldMapLevelSync', payload(next))
}

// Administrative choice: no task, allowance or cooldown applies or is used.
export function forceWorldLevel(c, target) {
    const { levels } = model(c.tables)
    ensure(levels.has(target), 'World level does not exist', ErrorCode.WorldDifficultyLevelNotExist)
    worldLevelLogin(c.tables, c.state)
    const saved = readDraftField(c.state, 'globalWorldLevel')
    ensure(valid(saved, levels), 'Global world level ledger unavailable', ErrorCode.GameConfig)
    c.state.globalWorldLevel = { ...saved, cur_level: target }
    c.pushBefore('CSProtoWorldMapLevelSync', payload(c.state.globalWorldLevel))
}

export function setWorldLevel(c, target) {
    const index = model(c.tables)
    const { levels } = index
    const task = levels.get(target)
    ensure(task !== undefined, 'World level does not exist', ErrorCode.WorldDifficultyLevelNotExist)
    const saved = readDraftField(c.state, 'globalWorldLevel')
    ensure(valid(saved, levels), 'Global world level ledger unavailable', ErrorCode.GameConfig)
    ensure(target !== saved.cur_level, 'World level is already selected', ErrorCode.WorldDifficultyLevelSame)
    ensure(
        !task || readDraftField(c.state, 'taskRecords')?.some((r) => r.task_id === task && r.count > 0),
        'World level task is incomplete',
        ErrorCode.WorldDifficultyNotEnough,
    )
    const next = { ...saved, cur_level: target }
    if (saved.free_set) {
        next.free_set--
        if (!policy.freePreservesPaidTime) next.set_time = 0
    } else {
        if (index.seconds === undefined) {
            const rows = c.tables.get('game').filter((row) => row.title === 'WORLD_DIFFICULT_CD')
            const minutes = rows.length === 1 ? rows[0].value : undefined
            ensure(
                /^\d+$/.test(minutes) && uint(Number(minutes) * 60),
                'Invalid world level cooldown',
                ErrorCode.GameConfig,
            )
            index.seconds = Number(minutes) * 60
        }
        ensure(uint(c.now) && c.now > 0, 'Invalid world level timestamp', ErrorCode.GameConfig)
        ensure(
            !saved.set_time || c.now - saved.set_time > index.seconds,
            'World level change is on cooldown',
            ErrorCode.WorldDifficultyChangeCD,
        )
        next.set_time = c.now
    }
    c.state.globalWorldLevel = next
    c.pushBefore('CSProtoWorldMapLevelSync', payload(next))
    return {}
}
