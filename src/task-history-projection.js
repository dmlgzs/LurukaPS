import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const warnings = new Set()
const positive = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff

// Historical completions/claim receipts remain authoritative in the save.
// They are not executable nodes in the current client's metadata or task UI.
export function projectTaskHistory(graphs, value, activities, now) {
    if (value.tasks === undefined) return value
    ensure(Array.isArray(value.tasks), 'Task snapshot roster is malformed', ErrorCode.GameConfig)
    let changed = false
    const tasks = value.tasks.map((task) => {
        ensure(
            task && typeof task === 'object' && !Array.isArray(task) && positive(task.task_id),
            'Task snapshot identity is malformed',
            ErrorCode.GameConfig,
        )
        const graph = graphs.get(task.task_id),
            missing = new Set()
        let projected = task
        const activity = graph.config?.type === 4 && activities?.guideByTask?.get(task.task_id)
        if (activity) {
            // TaskManager.GetExternParams(1) resolves the activity. 9853 uses
            // final_time for expiry, while the save uses it for the end ACK.
            const { end_time } = activities.window(activity, now)
            ensure(positive(end_time), 'Invalid activity task deadline', ErrorCode.GameConfig)
            projected = { ...task, extern_params: [1, activity.id, 0], final_time: end_time }
            changed = true
        } else if (task.final_time && task.nodes?.some((node) => node.node_id === graph.end)) {
            // Do not let OnServerTimeSync remove a task awaiting TaskFinish.
            projected = { ...task }
            delete projected.final_time
            changed = true
        }
        for (const field of ['finish_nodes', 'reward_nodes']) {
            if (task[field] === undefined) continue
            ensure(
                Array.isArray(task[field]) && task[field].every(positive),
                'Task snapshot history is malformed',
                ErrorCode.GameConfig,
            )
            const kept = task[field].filter((id) => {
                if (graph.nodes.has(id)) return true
                missing.add(id)
                return false
            })
            if (kept.length === task[field].length) continue
            projected = { ...projected, [field]: kept }
            changed = true
        }
        if (missing.size) {
            const key = `${task.task_id}:${[...missing].sort((a, b) => a - b).join(',')}`
            if (!warnings.has(key)) {
                warnings.add(key)
                if (warnings.size > 256) warnings.delete(warnings.values().next().value)
                try {
                    console.warn(
                        '[task-history] ' +
                            JSON.stringify({
                                taskId: task.task_id,
                                missingHistoryIds: [...missing],
                                action: 'preserve-saved-history-omit-unavailable-wire-nodes',
                            }),
                    )
                } catch {
                    /* Optional diagnostics must not change task delivery. */
                }
            }
        }
        return projected
    })
    return changed ? { ...value, tasks } : value
}
