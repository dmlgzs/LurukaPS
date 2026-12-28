const sources = new WeakMap()

// Definition data only: group lazily for the requested task, preserving source
// order and zero-reward rows. Eligibility and payment remain with each caller.
// Like Tables indices, grouping keys belong to the configuration instance;
// replacing the table or changing its length starts a new grouping view.
export function taskStepRows(tables, id) {
    const rows = tables.get('task_step')
    let index = sources.get(rows)
    if (!index || index.length !== rows.length) {
        index = { length: rows.length, tasks: new Map() }
        sources.set(rows, index)
    }
    let group = index.tasks.get(id)
    if (!group) {
        group = Object.freeze(rows.filter((row) => row.taskId === id))
        index.tasks.set(id, group)
    }
    return group
}
