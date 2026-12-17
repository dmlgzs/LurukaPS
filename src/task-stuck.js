import { createHash } from 'node:crypto'
import policy from '../configs/task-stuck-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogues = new WeakMap(),
    sessions = new Map()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function catalogue(tables) {
    let result = catalogues.get(tables)
    if (result) return result
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.clock === 'online-unpaused-active-task-dungeon' &&
            policy.onProgress === 'reset-interval' &&
            policy.onStuck === 'notify-once-per-interval' &&
            policy.historical === 'no-backfill' &&
            Number.isSafeInteger(policy.observationIntervalSeconds) &&
            policy.observationIntervalSeconds > 0,
        'Invalid LOCAL task-stuck policy',
        ErrorCode.GameConfig,
    )
    const threshold = Number(tables.get('game').find((row) => row.title === policy.thresholdTitle)?.value)
    ensure(uint(threshold) && threshold > 0, 'Task-stuck detection time is unavailable', ErrorCode.GameConfig)
    result = {
        threshold,
        ids: new Set(
            tables
                .get('dungeon_task')
                .filter((row) => row.isSkip === 1)
                .map((row) => row.dungeonId),
        ),
    }
    catalogues.set(tables, result)
    return result
}
function sessionScope(token) {
    if (!token) return null
    let result = sessions.get(token)
    if (!result) {
        result = createHash('sha256').update(String(token)).digest('hex')
        sessions.set(token, result)
        if (sessions.size > 256) sessions.delete(sessions.keys().next().value)
    }
    return result
}
function current(tables, state) {
    const run = state.storyCampaign
    if (!policy.enabled || !run || run.status !== 2 || run.map_id !== state.world.map_id || !run.task_ids?.length)
        return null
    const config = catalogue(tables)
    if (!config.ids.has(run.dungeon_id)) return null
    const task = state.tasks?.find((entry) => run.task_ids.includes(entry.task_id)),
        node = task?.nodes?.[0]
    if (!node) return null
    const epoch = state.taskEpochs?.[task.task_id] ?? 0,
        key = `${task.task_id}:${epoch}:${node.node_id}`,
        signature = JSON.stringify([task.nodes, task.finish_nodes]),
        running = state.world.client_loaded === true && !state.world.pause?.operate
    return { run, task, node, key, signature, running, threshold: config.threshold }
}
export function taskStuckDue(tables, state, now, token) {
    const scope = current(tables, state),
        session = sessionScope(token)
    if (!scope || !session) return false
    const clock = scope.run.task_stuck?.clock
    return (
        !clock ||
        clock.key !== scope.key ||
        clock.signature !== scope.signature ||
        clock.session !== session ||
        clock.running !== scope.running ||
        (scope.running && !clock.notified && now - clock.at >= policy.observationIntervalSeconds)
    )
}
export function observeTaskStuck(c) {
    const scope = current(c.tables, c.state),
        session = sessionScope(c.combatSessionId)
    if (!scope || !session) return false
    ensure(uint(c.now), 'Invalid task-stuck clock', ErrorCode.GameConfig)
    const saved = scope.run.task_stuck ?? { version: 1, records: {} },
        old = saved.clock
    ensure(
        saved.version === 1 && saved.records && typeof saved.records === 'object' && !Array.isArray(saved.records),
        'Task-stuck history is malformed',
        ErrorCode.GameConfig,
    )
    if (old)
        ensure(
            typeof old.key === 'string' &&
                typeof old.signature === 'string' &&
                uint(old.at) &&
                uint(old.seconds) &&
                typeof old.running === 'boolean' &&
                typeof old.notified === 'boolean',
            'Task-stuck clock is malformed',
            ErrorCode.GameConfig,
        )
    const unchanged = old?.key === scope.key && old.signature === scope.signature,
        pauseAt = c.state.world.pause?.updated_at,
        until = !scope.running && c.state.world.pause?.operate && uint(pauseAt) ? Math.min(c.now, pauseAt) : c.now,
        delta = unchanged && old.session === session && old.running ? Math.max(0, until - old.at) : 0,
        clock = {
            key: scope.key,
            signature: scope.signature,
            session,
            at: c.now,
            running: scope.running,
            seconds: unchanged ? Math.min(scope.threshold, old.seconds + delta) : 0,
            notified: unchanged ? old.notified : false,
        }
    let record = saved.records[scope.key]
    if (!clock.notified && clock.seconds >= scope.threshold) {
        if (record)
            ensure(
                [record.times, record.stuck_time, record.previous_stuck_time].every(uint),
                'Task-stuck record is malformed',
                ErrorCode.GameConfig,
            )
        ensure((record?.times ?? 0) < 0xffffffff, 'Task-stuck counter overflow', ErrorCode.GameConfig)
        record = {
            task_id: scope.task.task_id,
            task_node: scope.node.node_id,
            times: (record?.times ?? 0) + 1,
            is_sync: false,
            stuck_time: c.now,
            previous_stuck_time: record?.stuck_time ?? 0,
        }
        clock.notified = true
        c.push('CSPrototTaskStuckSync', { stuck_record: record })
    }
    scope.run.task_stuck = {
        ...saved,
        clock,
        records: record ? { ...saved.records, [scope.key]: record } : saved.records,
    }
    return true
}
