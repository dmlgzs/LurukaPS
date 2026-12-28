import { acceptTask, taskNodeCompleted, taskUnlocked, TaskGraphs } from './tasks.js'
import { taskPackageEligible, taskPackageRestoreRequired } from './task-package-scope.js'
import { duelAreaLevel } from './kibo-duel-progress.js'
import { readDraftField } from './dirty-rows.js'
import { taskIdIndex } from './task-id-index.js'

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
            typeof row.triggerCondition === 'string' &&
            /^(12045|12100)#([1-9]\d*)#([1-9]\d*)$/.exec(row.triggerCondition)
        if (!match) {
            if (
                typeof row.triggerCondition !== 'string' ||
                ['12045', '12100'].includes(row.triggerCondition.split('#')[0])
            )
                unavailable.push({ id: row.Id, reason: 'invalid-task-step-trigger-condition' })
            else unsupported.push(row.Id)
            continue
        }
        const condition = Number(match[1]),
            sourceTask = Number(match[2]),
            sourceNode = Number(match[3]),
            targetTask = typeof row.taskId === 'string' && /^[1-9]\d*$/.test(row.taskId) ? Number(row.taskId) : NaN
        if (![sourceTask, sourceNode, targetTask].every(positive)) {
            unavailable.push({ id: row.Id, reason: 'invalid-task-trigger-arguments' })
            continue
        }
        if (
            tables.find('common_condition', condition)?.name !==
            (condition === 12045 ? 'CompleteTaskStep' : 'KiboDuelAreaLevel')
        ) {
            unavailable.push({ id: row.Id, reason: 'task-step-condition-contract-unavailable' })
            continue
        }
        const source = condition === 12045 ? tables.find('task', sourceTask) : null,
            target = tables.find('task', targetTask)
        if ((condition === 12045 && !source) || !target) {
            unavailable.push({ id: row.Id, reason: 'task-trigger-definition-unavailable' })
            continue
        }
        if (
            condition === 12100 &&
            (!tables.get('kibo_duel_area_type').some((area) => area.Id === sourceTask) ||
                !tables
                    .get('kibo_duel_area_level')
                    .some((level) => level.areaType === sourceTask && level.level === sourceNode))
        ) {
            unavailable.push({ id: row.Id, reason: 'task-trigger-area-level-unavailable' })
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
            if ((source && !taskPackageEligible(source)) || !taskPackageEligible(target)) {
                unsupported.push(row.Id)
                continue
            }
        } catch (error) {
            unavailable.push({ id: row.Id, reason: 'invalid-trigger-task-package-mode', message: error.message })
            continue
        }
        try {
            const sourceGraph = condition === 12045 ? graphs.get(sourceTask) : null,
                targetGraph = graphs.get(targetTask)
            if (sourceGraph && !sourceGraph.nodes.has(sourceNode)) {
                unavailable.push({ id: row.Id, reason: 'task-trigger-source-node-unavailable' })
                continue
            }
            valid.push(
                condition === 12045
                    ? { id: row.Id, condition, sourceTask, sourceNode, targetTask, targetGraph }
                    : { id: row.Id, condition, areaId: sourceTask, level: sourceNode, targetTask, targetGraph },
            )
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

export function unlockTriggeredTasks(tables, state, now, graphs = new TaskGraphs(tables)) {
    const added = [],
        levels = new Map()
    let active, completed, accepted
    for (const trigger of taskTriggerCatalogue(tables, graphs).valid) {
        if (
            (active ??= taskIdIndex(readDraftField(state, 'tasks'))).has(trigger.targetTask) ||
            accepted?.has(trigger.targetTask) ||
            (completed ??= taskIdIndex(readDraftField(state, 'taskRecords'), true)).has(trigger.targetTask)
        )
            continue
        if (trigger.condition === 12045) {
            if (
                taskPackageRestoreRequired(state, trigger.sourceTask) ||
                !taskNodeCompleted(state, trigger.sourceTask, trigger.sourceNode)
            )
                continue
        } else {
            if (!levels.has(trigger.areaId)) levels.set(trigger.areaId, duelAreaLevel(tables, state, trigger.areaId))
            if (levels.get(trigger.areaId) < trigger.level) continue
        }
        if (!taskUnlocked(trigger.targetGraph, state, { tables, accepting: true })) continue
        acceptTask(trigger.targetGraph, state, now)
        accepted ??= new Set()
        accepted.add(trigger.targetTask)
        added.push(trigger.targetTask)
    }
    return added
}
