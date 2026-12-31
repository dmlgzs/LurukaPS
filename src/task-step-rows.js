const sources = new WeakMap()
const empty = Object.freeze([])

// Index by the original numeric task ID once per source array. Keep row
// references, duplicate descriptions and author order. Never cache grants.
export function taskStepRows(tables, id) {
    const rows = tables.get('task_step')
    let index = sources.get(rows)
    if (!index || index.length !== rows.length) {
        const tasks = Map.groupBy(rows, (row) => row.taskId)
        for (const group of tasks.values()) Object.freeze(group)
        index = { length: rows.length, tasks }
        sources.set(rows, index)
    }
    return index.tasks.get(id) ?? empty
}
