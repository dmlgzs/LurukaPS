import { ErrorCode } from './error-codes.js'
import { TaskGraphs, asList, taskVisibleAtLevel } from './tasks.js'
import { taskPackageRestoreRequired } from './task-package-scope.js'
import { ensure } from './handlers/common.js'
import { taskActionData, taskOverrideNodeIds } from './task-action-data.js'
import { readDraftField } from './dirty-rows.js'
const graphsByTables = new WeakMap()
function catalog(tables) {
    let graphs = graphsByTables.get(tables)
    if (!graphs) {
        graphs = new TaskGraphs(tables)
        graphsByTables.set(tables, graphs)
    }
    return graphs
}
function staticTransferForNodes(graph, nodes) {
    if (!graph.transports.length) return null
    const executing = new Set(nodes)
    for (const source of graph.transports) {
        if (source.dataStaticType !== 540020) continue
        const data = source.__type_TaskNodeTransposData
        if (!data) continue
        const nodeId = asList(data.taskKeepList).find((id) => executing.has(id))
        if (nodeId !== undefined) return { data, nodeId }
    }
    return null
}
// Current FallStepTransportAction0602ba99 uses the first matching static
// declaration, then the first matching keep-list node. This is a lookup,
// not permission to teleport or evidence that a task condition completed.
export function taskStaticRecoveryPoint(tables, task) {
    if (!task?.nodes?.length) return null
    const selected = staticTransferForNodes(
            catalog(tables).get(task.task_id),
            task.nodes.map((node) => node.node_id),
        ),
        point = selected && tables.find('world_borthpos', selected.data.transPoint)
    return point ? { point, node_id: selected.nodeId } : null
}
const tracePriorities = new WeakMap()
function priorityOrder(tables) {
    const source = tables.get('game')
    let rank = tracePriorities.get(source)
    if (!rank) {
        const order = source.find((row) => row.title === 'TASK_PRIORITY_ORDER')?.value
        ensure(
            typeof order === 'string' && /^\d+(\|\d+)*$/.test(order),
            'Task priority order unavailable',
            ErrorCode.GameConfig,
        )
        rank = new Map(order.split('|').map((type, i) => [Number(type), i + 1]))
        tracePriorities.set(source, rank)
    }
    return rank
}

// TaskStore takes the last sorted traced task: earlier configured type
// first, then higher task ID. Do not fall through to a lower-priority task.
export function tracedStuckPoint(tables, state) {
    let selected,
        best = Infinity
    for (const task of readDraftField(state, 'tasks') ?? []) {
        if (!task.client_trace || !task.nodes?.length || task.task_id === state.pendingTaskStorySync?.task_id) continue
        const cfg = tables.find('task', task.task_id)
        if (!cfg || !taskVisibleAtLevel(tables, state, task) || taskPackageRestoreRequired(state, task.task_id))
            continue
        const rank = priorityOrder(tables).get(cfg.type) ?? 9999
        if (rank < best || (rank === best && task.task_id > selected.task_id)) {
            best = rank
            selected = task
        }
    }
    if (!selected) return null
    const run = state.storyCampaign
    if (run && (run.status !== 2 || run.map_id !== state.world.map_id || !run.task_ids?.includes(selected.task_id)))
        return null
    const graph = catalog(tables).get(selected.task_id)
    // GetTaskTransferData iterates executing nodes before static entries.
    for (const node of selected.nodes) {
        const match = staticTransferForNodes(graph, [node.node_id])
        if (match) return tables.find('world_borthpos', match.data.transPoint) ?? null
    }
    return null
}
export function taskActions(node, phase = 'before') {
    const data =
        node.__type_TaskConditionNodeData ??
        node.__type_TaskConditonBranchNodeData ??
        node.__type_TaskActionNodeData ??
        node.__type_TaskEndExportData ??
        {}
    return asList(phase === 'before' ? (data.beforActionList ?? data.actionList) : data.afterActionList).map(
        taskActionData,
    )
}
export function taskBirthPoint(tables, id, map) {
    const points = tables.get('world_borthpos')
    const point = id ? points.find((p) => p.id === id) : points.find((p) => p.cityId === map && p.mainPoint === 1)
    ensure(point && (!map || point.cityId === map), 'Task scene birth point unavailable', ErrorCode.NotFoundBirthPoint)
    return point
}
export function moveTaskScene(tables, state, point, remember = true) {
    if (remember && state.world.map_id !== point.cityId) {
        const w = state.world,
            history = (state.worldHistory ??= [])
        history.push({ map_id: w.map_id, point_id: w.point_id, area_id: w.area_id, pos: { ...w.pos }, angle: w.angle })
        if (history.length > 8) history.shift()
    }
    Object.assign(state.world, tables.position(point))
}
// Server-side TeamChange has no network request in CBT3. Apply once per node
// before the client starts its story queue. Legacy wrong-scene saves recover here.
export function prepareTaskScenes(tables, state, { login = false, beforeTransfer } = {}) {
    // Standalone solo challenges restore their own room and formation on
    // login. Defer unrelated main-story moves without consuming the node.
    // Story campaigns still own their configured task transfers.
    const map = state.world?.map_id
    if (
        map &&
        !state.sharedTeamRun &&
        (state.abyssRun?.map_id === map ||
            state.cultTrial?.map_id === map ||
            readDraftField(state, 'entrust')?.run?.map_id === map)
    )
        return false
    const graphs = catalog(tables)
    let receipts = readDraftField(state, 'taskSceneReceipts') ?? (state.taskSceneReceipts = {})
    function acknowledge(key) {
        receipts = state.taskSceneReceipts
        receipts[key] = true
    }
    let changed = false
    for (const task of readDraftField(state, 'tasks') ?? []) {
        if (tables.find('task', task.task_id)?.type !== 1) continue
        for (const node of task.nodes) {
            const key = `${task.task_id}:${readDraftField(state, 'taskEpochs')?.[task.task_id] ?? 0}:${node.node_id}`
            if (receipts[key]) continue
            const graph = graphs.get(task.task_id),
                config = graph.nodes.get(node.node_id),
                actions = taskActions(config)
            const afterTransfers = taskActions(config, 'after')
                .map((a) => a.__type_TaskTransferBaseData?.transferPointId)
                .filter(Boolean)
            if (
                node.client_before &&
                afterTransfers.some((id) => tables.find('world_borthpos', id)?.cityId === state.world.map_id)
            ) {
                // The client can transfer during After before reporting the
                // node complete. A missing legacy receipt must not rewind it
                // to the earlier Before scene on login or the next request.
                acknowledge(key)
                continue
            }
            const team = actions.find((a) => a.__type_TaskTeamChangeData?.changeScene > 0)?.__type_TaskTeamChangeData
            const transfers = actions.map((a) => a.__type_TaskTransferBaseData).filter((a) => a?.transferPointId > 0)
            // Multi-transfer story nodes must run their configured scene/story
            // sequence in order on the client. Prepositioning at the first point
            // can leave the rest of that sequence in the same scene.
            const transfer = transfers.length === 1 ? transfers[0] : null
            let point
            if (team) point = taskBirthPoint(tables, 0, team.changeScene)
            else if (node.client_before && transfer) point = taskBirthPoint(tables, transfer.transferPointId)
            else if (
                login &&
                graph.controllers.some(
                    (c) => c.__type_TaskTeamController && taskOverrideNodeIds(c).includes(node.node_id),
                )
            ) {
                const checkpoint = staticTransferForNodes(graph, [node.node_id])?.data
                if (checkpoint) {
                    // TaskGetStaticDataHandler.GetTaskTransferData 0602ee99
                    // logs and returns false when an optional static resume
                    // point is absent. It is not a mandatory transfer action.
                    point = tables.find('world_borthpos', checkpoint.transPoint)
                    if (!point) {
                        state.compatibilityDiagnostics ??= {}
                        state.compatibilityDiagnostics.taskStaticTransfers ??= {}
                        state.compatibilityDiagnostics.taskStaticTransfers[key] = {
                            reason: 'static-task-transfer-point-unavailable',
                            point_id: checkpoint.transPoint,
                        }
                    }
                }
            }
            if (!point) continue
            if (state.world.map_id !== point.cityId) {
                if (!changed) beforeTransfer?.()
                moveTaskScene(tables, state, point, !login)
                if (login)
                    state.pendingTaskScene = {
                        task_id: task.task_id,
                        node_id: node.node_id,
                        point_id: point.id,
                        map_id: point.cityId,
                    }
                changed = true
            }
            acknowledge(key)
        }
    }
    return changed
}
export function validateTaskTransfer(tables, state, r) {
    if (!r.task_id && !r.node_id) return null
    const task = state.tasks.find((t) => t.task_id === r.task_id),
        node = task?.nodes.find((n) => n.node_id === r.node_id)
    ensure(node, 'Task transfer node is not active')
    const config = catalog(tables).get(r.task_id).nodes.get(r.node_id)
    const allowed = [...taskActions(config), ...taskActions(config, 'after')]
        .map((a) => a.__type_TaskTransferBaseData?.transferPointId)
        .filter(Boolean)
    ensure(allowed.includes(r.point_id), 'Task transfer point is not configured')
    return taskBirthPoint(tables, r.point_id, r.map_id)
}

// Current ProxyManager.RequestTransfer060285ba drops task/node IDs on its
// same-scene 9132 route. Authorize from pending server-owned task actions;
// client_trans_data is only the loading presentation, not a permission token.
export function currentTaskTransferPoint(tables, state, point) {
    if (!point || point.cityId !== state.world.map_id) return null
    for (const task of state.tasks ?? []) {
        if (!task.nodes?.length) continue
        const graph = catalog(tables).get(task.task_id)
        for (const node of task.nodes) {
            const config = graph.nodes.get(node.node_id)
            ensure(config, 'Active task node configuration unavailable', ErrorCode.GameConfig)
            let phase = 'before'
            if (node.client_before) {
                const data = config.__type_TaskConditionNodeData
                // All current after-transfer declarations belong to ordinary
                // condition nodes. Branch arbitration needs its own contract.
                if (!data) continue
                const ready = asList(data.conditionList).every((condition, index) => {
                    const optional = condition.__type_TaskConditionBaseData?.unneedCompleted
                    return optional === true || optional === 1 || node.client_cond_after?.[index] === true
                })
                if (!ready) continue
                // CondAfter is a server-validated receipt. Rechecking a range
                // here would break a later transfer in the same After queue.
                phase = 'after'
            }
            if (
                taskActions(config, phase).some(
                    (action) => action.__type_TaskTransferBaseData?.transferPointId === point.id,
                )
            )
                return point
        }
    }
    return null
}
