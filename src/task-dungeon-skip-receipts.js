// Only a delivered skip in the same task epoch can acknowledge cancelled
// client callbacks. A new accepted attempt never inherits this authority.
export function skippedTaskReplay(state, taskId) {
    if (
        state.tasks?.some((task) => task.task_id === taskId) ||
        !state.taskRecords?.some((record) => record.task_id === taskId && record.count > 0)
    )
        return false
    const epoch = state.taskEpochs?.[taskId] ?? 0
    for (const clear of Object.values(state.storyCampaignClears ?? {}))
        for (const receipt of Object.values(clear.skip_receipts ?? {}))
            if (
                receipt.origin === 'LOCAL' &&
                receipt.completed_tasks?.includes(taskId) &&
                receipt.epochs?.[taskId] === epoch
            )
                return true
    return false
}
