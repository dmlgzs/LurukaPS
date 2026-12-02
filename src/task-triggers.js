import { acceptTask, taskNodeCompleted, taskUnlocked } from './tasks.js'
import { taskPackageEligible, taskPackageRestoreRequired } from './task-package-scope.js'

const catalogues = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

export function taskTriggerCatalogue(tables, graphs) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const rows = tables.get('task_trigger'),
        valid = [],
        unavailable = [],
        unsupported = []
    const occurrences = new Map()
    for (const row of rows) occurrences.set(row?.Id, (occurrences.get(row?.Id) ?? 0) + 1)
    for (const row of rows) {
        if (!positive(row?.Id) || occurrences.get(row.Id) !== 1) {
            unavailable.push({ id: row?.Id ?? null, reason: 'invalid-or-duplicate-trigger-identity' })
            continue
        }
        const match =
            typeof row.triggerCondition === 'string' && /^12045#([1-9]\d*)#([1-9]\d*)$/.exec(row.triggerCondition)
        if (!match) {
            if (typeof row.triggerCondition !== 'string' || row.triggerCondition.split('#')[0] === '12045')
                unavailable.push({ id: row.Id, reason: 'invalid-task-step-trigger-condition' })
            else unsupported.push(row.Id)
            continue
        }
        const sourceTask = Number(match[1]),
            sourceNode = Number(match[2]),
            targetTask = typeof row.taskId === 'string' && /^[1-9]\d*$/.test(row.taskId) ? Number(row.taskId) : NaN
        if (![sourceTask, sourceNode, targetTask].every(positive)) {
            unavailable.push({ id: row.Id, reason: 'invalid-task-trigger-arguments' })
            continue
        }
        if (tables.find('common_condition', 12045)?.name !== 'CompleteTaskStep') {
            unavailable.push({ id: row.Id, reason: 'task-step-condition-contract-unavailable' })
            continue
        }
        const source = tables.find('task', sourceTask),
            target = tables.find('task', targetTask)
        if (!source || !target) {
            unavailable.push({ id: row.Id, reason: 'task-trigger-definition-unavailable' })
            continue
        }
        // All current matching targets are nonrepeatable. A persistent source
        // condition alone does not prove when to start another repeat attempt.
        if (![0, 1].includes(target.canRepeat)) {
            unavailable.push({ id: row.Id, reason: 'invalid-trigger-target-repeatability' })
            continue
        }
        if (target.canRepeat === 1) {
            unsupported.push(row.Id)
            continue
        }
        try {
            if (!taskPackageEligible(source) || !taskPackageEligible(target)) {
                unsupported.push(row.Id)
                continue
            }
        } catch (error) {
            unavailable.push({ id: row.Id, reason: 'invalid-trigger-task-package-mode', message: error.message })
            continue
        }
        try {
            const sourceGraph = graphs.get(sourceTask),
                targetGraph = graphs.get(targetTask)
            if (!sourceGraph.nodes.has(sourceNode)) {
                unavailable.push({ id: row.Id, reason: 'task-trigger-source-node-unavailable' })
                continue
            }
            valid.push({ id: row.Id, sourceTask, sourceNode, targetTask, targetGraph })
        } catch (error) {
            // One extracted row with a bad graph must not disable unrelated
            // valid triggers. No old graph or invented target is substituted.
            unavailable.push({ id: row.Id, reason: 'task-trigger-graph-unavailable', message: error.message })
        }
    }
    const model = { valid, unavailable, unsupported }
    if (unavailable.length)
        console.warn('[task-trigger]', JSON.stringify({ event: 'unavailable-trigger-rows', rows: unavailable }))
    catalogues.set(tables, model)
    return model
}

export function unlockTriggeredTasks(tables, state, now, graphs) {
    const added = []
    for (const trigger of taskTriggerCatalogue(tables, graphs).valid) {
        if (
            state.tasks.some((task) => task.task_id === trigger.targetTask) ||
            (state.taskRecords ?? []).some((record) => record.task_id === trigger.targetTask && record.count > 0) ||
            taskPackageRestoreRequired(state, trigger.sourceTask) ||
            !taskNodeCompleted(state, trigger.sourceTask, trigger.sourceNode) ||
            !taskUnlocked(trigger.targetGraph, state, { tables, accepting: true })
        )
            continue
        acceptTask(trigger.targetGraph, state, now)
        added.push(trigger.targetTask)
    }
    return added
}
