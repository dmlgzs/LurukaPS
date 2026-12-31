// TaskStore.SetSyncData applies 9853 incrementally, including during login.
// Do not use the official map objects, expiry or activity parameters as
// server-side receipts. The current task projection supplies its own calendar.
export function capturedTasks(tables, syncs) {
    const tasks = new Map(),
        records = new Map(),
        items = new Map(),
        traced = new Set()
    for (const sync of syncs) {
        // Deletion ends an attempt, even when this message also reaccepts it.
        for (const id of sync.del_tasks ?? []) {
            tasks.delete(id)
            traced.delete(id)
        }
        for (const id of sync.del_task_records ?? []) records.delete(id)
        for (const row of sync.task_records ?? []) records.set(row.task_id, row)
        for (const row of sync.tasks ?? []) {
            let task = tasks.get(row.task_id)
            if (!task) {
                if (!tables.find('task', row.task_id)) continue
                task = {
                    task_id: row.task_id,
                    start_time: row.start_time,
                    nodes: [],
                    finished: new Set(),
                    rewarded: new Set(),
                }
                tasks.set(row.task_id, task)
            }
            for (const id of row.finish_nodes ?? []) task.finished.add(id)
            for (const id of row.reward_nodes ?? []) task.rewarded.add(id)
            // RefreshTaskData replaces the active list. RefreshValue keeps
            // the previous arrays when the same node has no array update.
            const previous = new Map(task.nodes.map((n) => [n.node_id, n]))
            task.nodes = (row.nodes ?? [])
                .filter((n) => !task.finished.has(n.node_id))
                .map((n) => {
                    const prior = previous.get(n.node_id)
                    return {
                        ...n,
                        node_values: n.node_values?.length ? n.node_values : (prior?.node_values ?? []),
                        client_cond_after: n.client_cond_after?.length
                            ? n.client_cond_after
                            : (prior?.client_cond_after ?? []),
                    }
                })
        }
        // Item quantities are absolute, and removals follow updates. Trace
        // removals, in contrast, precede additions in SyncTraceTask.
        for (const row of sync.task_items ?? []) items.set(row.item_id, row)
        for (const id of sync.del_task_items ?? []) items.delete(id)
        for (const id of sync.del_trace_list ?? []) traced.delete(id)
        for (const id of sync.trace_list ?? []) traced.add(id)
    }
    return {
        taskRecords: [...records.values()],
        taskItems: [...items.values()],
        tasks: Array.from(tasks.values(), ({ task_id, start_time, nodes, finished, rewarded }) => ({
            task_id,
            start_time,
            nodes,
            client_trace: traced.has(task_id),
            finish_nodes: [...finished],
            reward_nodes: [...rewarded],
        })),
    }
}
