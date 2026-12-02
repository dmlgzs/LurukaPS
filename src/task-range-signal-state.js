// Lifecycle cleanup is independent of graph construction. makeNode remains a
// pure projection; only actual insertions/rebuilds invalidate prior signals.
export function clearTaskRangeSignals(state, taskId, nodeId) {
    const old = state.taskRangeSignals
    if (!old) return
    const entries = Object.fromEntries(
        Object.entries(old.entries ?? {}).filter(([key]) => {
            const parts = key.split(':')
            return Number(parts[0]) !== taskId || (nodeId !== undefined && Number(parts[2]) !== nodeId)
        }),
    )
    if (Object.keys(entries).length) state.taskRangeSignals = { ...old, entries }
    else delete state.taskRangeSignals
}
