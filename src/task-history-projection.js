import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const warnings = new Set()
const positive = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff

// Historical completions/claim receipts remain authoritative in the save.
// They are not executable nodes in the current client's metadata or task UI.
export function projectTaskHistory(graphs, value, activities, now) {
    if (value.tasks === undefined) return value
    ensure(Array.isArray(value.tasks), 'Task snapshot roster is malformed', ErrorCode.GameConfig)
    let changed = false,
        hidden
    const hide = (id) => {
        ;(hidden ??= new Set()).add(id)
    }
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
            const { start_time, end_time } = activities.window(activity, now)
            ensure(positive(end_time), 'Invalid activity task deadline', ErrorCode.GameConfig)
            if (now < start_time || now > end_time) {
                hide(task.task_id)
                return null
            }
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
    // A pending story may omit its task while retaining the trace. A future
    // start has a positive end time, so the client's expiry timer alone cannot
    // remove it. Only change TaskStore's view, never the saved attempt.
    if (activities?.guideByTask)
        for (const id of value.trace_list ?? []) {
            const activity = activities.guideByTask.get(id)
            if (!activity || hidden?.has(id)) continue
            const w = activities.window(activity, now)
            if (now < w.start_time || now > w.end_time) hide(id)
        }
    if (hidden) {
        const result = { ...value, tasks: tasks.filter(Boolean) }
        for (const field of ['new_task_ids', 'trace_list'])
            if (value[field]) result[field] = value[field].filter((id) => !hidden.has(id))
        for (const field of ['del_tasks', 'del_trace_list'])
            result[field] = [...new Set([...(value[field] ?? []), ...hidden])]
        if (hidden.has(result.trace_id)) delete result.trace_id
        return result
    }
    return changed ? { ...value, tasks } : value
}
