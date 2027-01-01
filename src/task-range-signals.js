import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { TaskGraphs, nodeConditions, conditionValue, taskVisibleAtLevel } from './tasks.js'
import { deliveryKey } from './task-delivery.js'
import { taskRangeContains, taskRangeShape } from './task-condition-events.js'
import policy from '../configs/task-condition-event-policy.json' with { type: 'json' }
import { requestStateWrite, requestRowWrite } from './request-writes.js'

const catalogs = new WeakMap()
const supported = (data) =>
    data?.listenObject === -1 &&
    data.count === 1 &&
    data.listenOnlyOnceIN === true &&
    data.listenOnlyOnceOut === false &&
    data.softLockNotify === 0 &&
    ([1, 2, 3].includes(data.shapeType) || (data.shapeType === 0 && data.areaId > 0))

function candidates(c) {
    let graphs = catalogs.get(c.tables)
    if (!graphs) {
        graphs = new TaskGraphs(c.tables)
        catalogs.set(c.tables, graphs)
    }
    const active = new Map()
    for (const task of c.state.tasks ?? []) {
        if (task.client_trace !== true) continue
        const graph = graphs.get(task.task_id)
        for (const node of task.nodes) {
            nodeConditions(graph.nodes.get(node.node_id)).forEach((condition, index) => {
                const base = condition.__type_TaskConditionBaseData,
                    data = base?.__type_TaskCondRangeTriggerData,
                    key = deliveryKey(c.state, task.task_id, node.node_id, index)
                if (
                    condition.conditionId !== 2519 ||
                    condition.contentType !== 16370 ||
                    !supported(data) ||
                    !(base.mapData?.sceneId === 0 || base.mapData?.sceneId === c.state.world.map_id) ||
                    (c.state.taskEvents?.[key] ?? 0) >= 1
                )
                    return
                const definition = createHash('sha256')
                    .update(JSON.stringify([base.mapData.sceneId, data, policy.player_position_tolerance_meters]))
                    .digest('hex')
                active.set(key, { task, node, index, shape: taskRangeShape(c.tables, data), definition })
            })
        }
    }
    return active
}

function envelope(c, active) {
    const connection = c.connectionKey ?? c.combatSessionId
    ensure(
        typeof connection === 'string' && connection.length > 0,
        'Task range connection scope is unavailable',
        ErrorCode.InvalidLogic,
    )
    const session = createHash('sha256').update(connection).digest('hex'),
        map = c.state.world.map_id,
        epoch = c.state.world.eventEpoch ?? 0,
        old = c.state.taskRangeSignals,
        entries = {}
    if (old?.version === 1 && old.session === session && old.map === map && old.sceneEpoch === epoch)
        for (const [key, current] of active) {
            const entry = old.entries?.[key]
            if (entry?.definition === current.definition)
                entries[key] = {
                    definition: current.definition,
                    reported: entry.reported === true,
                    entered: entry.entered === true,
                }
        }
    return { version: 1, session, map, sceneEpoch: epoch, entries }
}

function save(state, value) {
    if (Object.keys(value.entries).length) state.taskRangeSignals = value
    else delete state.taskRangeSignals
    requestStateWrite(state, 'taskRangeSignals')
}

// A valid client callback and a server-accepted hero sample are independent
// signals. Neither a remote report nor movement by itself grants task credit.
export function receiveTaskRangeReport(c, task, data, node, index, inside) {
    const key = deliveryKey(c.state, task.task_id, node.node_id, index)
    if (data.listenObject !== -1 || (c.state.taskEvents?.[key] ?? 0) >= 1) return true
    const active = candidates(c),
        current = active.get(key)
    ensure(current, 'Task range has no current controlled-hero scope', ErrorCode.InvalidArgument)
    const value = envelope(c, active),
        previous = value.entries[key]
    const entered = inside || previous?.entered === true
    if (node.client_before && entered) {
        delete value.entries[key]
        save(c.state, value)
        return true
    }
    value.entries[key] = { definition: current.definition, entered, reported: true }
    save(c.state, value)
    return false
}

// Called only after StateUpdate accepts the real non-mounted, non-transformed
// controlling hero. Every shared movement-fork branch is replaced before edits.
export function reconcileTaskRangeSignals(c, position) {
    const active = candidates(c)
    if (!active.size) {
        delete c.state.taskRangeSignals
        requestStateWrite(c.state, 'taskRangeSignals')
        return
    }
    const value = envelope(c, active),
        changed = new Map()
    let events = c.state.taskEvents
    for (const [key, current] of active) {
        const enters = position && taskRangeContains(current.shape, position, policy.player_position_tolerance_meters)
        const previous = value.entries[key]
        if (!enters && !previous?.entered) continue
        if (!previous?.reported || !current.node.client_before) {
            value.entries[key] = {
                definition: current.definition,
                entered: true,
                reported: previous?.reported === true,
            }
            continue
        }
        events = { ...events, [key]: 1 }
        c.state.taskEvents = events
        requestStateWrite(c.state, 'taskEvents')
        let task = changed.get(current.task.task_id)
        if (!task) {
            task = structuredClone(current.task)
            changed.set(task.task_id, task)
        }
        const node = task.nodes.find((row) => row.node_id === current.node.node_id)
        node.node_values[current.index] = conditionValue(
            nodeConditions(catalogs.get(c.tables).get(task.task_id).nodes.get(node.node_id))[current.index],
            c.state,
            { taskId: task.task_id, nodeId: node.node_id, index: current.index },
        )
        delete value.entries[key]
    }
    save(c.state, value)
    if (!changed.size) return
    c.state.tasks = c.state.tasks.map((task) => changed.get(task.task_id) ?? task)
    for (const task of changed.values()) requestRowWrite(c.state, 'tasks', task, task.task_id)
    const visible = [...changed.values()].filter(
        (task) => taskVisibleAtLevel(c.tables, c.state, task) && task.task_id !== c.state.pendingTaskStorySync?.task_id,
    )
    if (visible.length) c.push('CSProtoTaskSync', { tasks: visible })
}
