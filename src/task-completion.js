import { markAchievementSource } from './dirty-rows.js'
import { clearTaskRangeSignals } from './task-range-signal-state.js'
import { grantRewards, parseRewards } from './rewards.js'

// Callers validate either the normal end node or an explicitly admitted skip.
// Keep the reward receipt and completion record on the same transaction.
export function commitTaskCompletion(c, graph, task) {
    const id = graph.config.id,
        key = `${id}:${c.state.taskEpochs?.[id] ?? 0}`,
        receipts = (c.state.taskFinishReceipts ??= {})
    task.final_time ??= c.now
    const delivered = receipts[key] !== undefined,
        rewards = delivered ? [] : grantRewards(c.tables, c.state, parseRewards(graph.config.taskReward))
    receipts[key] ??= rewards
    c.state.taskRecords ??= []
    let record = c.state.taskRecords.find((entry) => entry.task_id === id)
    if (!record) {
        record = { task_id: id, count: 0, time: 0 }
        c.state.taskRecords.push(record)
    }
    markAchievementSource(c.state, 'completed-task')
    if (!delivered || !record.count) {
        record.count++
        record.time = c.now
    }
    clearTaskRangeSignals(c.state, id)
    c.state.tasks = c.state.tasks.filter((entry) => entry.task_id !== id)
    return rewards
}
