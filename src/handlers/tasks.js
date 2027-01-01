import { markAchievementSource, readDraftField } from '../dirty-rows.js'
import { retiredLiveTaskCallback } from '../live-task-edit.js'
import { reconcileTaskNpcRangeReports } from '../task-npc-range-reports.js'
import { clearTaskRangeSignals } from '../task-range-signal-state.js'
import { reconcileTaskRangeSignals } from '../task-range-signals.js'
import { ErrorCode } from '../error-codes.js'
import { rewardSource } from '../reward-source.js'
import { submitTaskItems, deliveryKey, deliveryComplete, instanceDeliveryReplay } from '../task-delivery.js'
import { taskBranchExit } from '../task-branch-flow.js'
import { requireTaskLimits } from '../task-limits.js'
import { applyTaskItemActions } from '../task-items.js'
import { applyTaskOrganStateActions } from '../task-world-state-actions.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { ensure } from './common.js'
import { clearWorkFoodTaskWitnesses } from '../task-work-food-witness.js'
import { clearTaskCultivationWitnesses } from '../task-cultivated-land.js'
import { reconcileDuelAreaProgress } from '../kibo-duel-progress.js'
import { publishWorldLevelUnlock } from '../world-level.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { advanceStoryCampaignTask } from './story-campaign.js'
import { commitTaskCompletion } from '../task-completion.js'
import { skippedTaskReplay } from '../task-dungeon-skip-receipts.js'
import { taskStepRows } from '../task-step-rows.js'
import { currentTaskAvailable } from '../task-compatibility.js'
import { recoverInitialDungeonKills } from '../task-kills.js'
import {
    TaskGraphs,
    activeTask,
    activeNode,
    makeNode,
    nodeConditions,
    conditionValue,
    asList,
    conditionSatisfied,
    conditionTargetValue,
    taskAdmissionError,
    acceptTask,
    taskSnapshot,
    taskVisibleAtLevel,
    advancePetChoiceBranch,
    deferTaskSyncUntilAfterStories,
    canRecoverClearedDungeonNode,
    reconcileClearedDungeonBefore,
} from '../tasks.js'
// Use the table distinction between whole-task and node completion.
const taskRewards = (tables, rewards, operation = 'taskNodeComplete') => ({
    rewards,
    src: rewardSource(tables, operation),
})
export function registerTasks(register, tables) {
    const handlers = new Map()
    const on = (name, fn) => {
        const wrapped = ['TaskClientBefore', 'TaskClientCondAfter', 'TaskClientAfter', 'TaskRewardNode'].includes(name)
            ? (c, r) => {
                  if (retiredLiveTaskCallback(c, r)) {
                      const node = graphs.get(r.task_id).nodes.get(r.node_id)
                      ensure(node, 'Retired task callback node is invalid', ErrorCode.TaskNoNodeId)
                      if (name === 'TaskClientCondAfter')
                          ensure(
                              r.indexes?.length > 0 &&
                                  r.indexes.every(
                                      (index) =>
                                          Number.isSafeInteger(index) &&
                                          index >= 0 &&
                                          index < nodeConditions(node).length,
                                  ),
                              'Retired task callback index is invalid',
                              ErrorCode.TaskNodeIndexLimit,
                          )
                      sync(c, {}, true)
                      return ['TaskClientAfter', 'TaskRewardNode'].includes(name) ? taskRewards(tables, []) : {}
                  }
                  if (!skippedTaskReplay(c.state, r.task_id)) return fn(c, r)
                  const node = graphs.get(r.task_id).nodes.get(r.node_id)
                  ensure(node, 'Skipped task callback node is invalid', ErrorCode.TaskNoNodeId)
                  if (name === 'TaskClientCondAfter')
                      ensure(
                          r.indexes?.length > 0 &&
                              r.indexes.every(
                                  (index) =>
                                      Number.isSafeInteger(index) && index >= 0 && index < nodeConditions(node).length,
                              ),
                          'Skipped task callback index is invalid',
                          ErrorCode.TaskNodeIndexLimit,
                      )
                  return ['TaskClientAfter', 'TaskRewardNode'].includes(name) ? taskRewards(tables, []) : {}
              }
            : fn
        handlers.set(name, wrapped)
        register(name, wrapped)
    }
    const graphs = new TaskGraphs(tables)
    const drops = new WorldObjectCatalog(tables)
    // MultiTaskClient carries one list and has a single reply. Intermediate
    // snapshots can expose a partially processed list to TaskStore.
    const batchContext = (c) => ({ ...c, taskBatch: { before: false, after: false, ends: [] } })
    const sync = (c, extra = {}, beforeReply = false) => {
        if (c.taskBatch && !Object.keys(extra).length) {
            c.taskBatch[beforeReply ? 'before' : 'after'] = true
            return
        }
        const barrier = c.state.pendingTaskStorySync
        if (barrier) {
            barrier.extra = { ...(barrier.extra ?? {}), ...extra }
        }
        // The snapshot holds only the story owner. Other active tasks still
        // need their saved Before/CondAfter flags before the empty reply.
        ;(beforeReply ? c.pushBefore : c.push)('CSProtoTaskSync', { ...taskSnapshot(tables, c.state), ...extra })
    }
    const current = (c, r) => {
        const graph = graphs.get(r.task_id),
            task = activeTask(c.state, r.task_id),
            node = activeNode(task, r.node_id)
        if (graph.config.limitcondition_id) requireTaskLimits(tables, c.state, r.task_id)
        return { graph, task, node, config: graph.nodes.get(r.node_id) }
    }
    const applyOrganActions = (c, r, config, phase) => {
        const changed = applyTaskOrganStateActions(tables, c.state, r.task_id, r.node_id, config, phase)
        const objs = changed.filter((entry) => entry.map_id === c.state.world.map_id).map((entry) => entry.obj)
        if (objs.length)
            c.pushBefore('CSProtoWorldMapSync', {
                cmd: 2,
                map_id: c.state.world.map_id,
                map_info: {
                    creator_id: c.id,
                    map_id: c.state.world.map_id,
                    exist: true,
                    area_id: c.state.world.area_id,
                    objs,
                },
            })
        return changed.length > 0
    }
    const finished = (c, r) => {
        const task = activeTask(c.state, r.task_id),
            graph = graphs.get(r.task_id)
        return graph.nodes.has(r.node_id) &&
            (task.finish_nodes.includes(r.node_id) || (r.node_id === graph.end && task.final_time))
            ? task
            : null
    }
    const rewardNode = (c, task, nodeId) => {
        task.reward_nodes ??= []
        if (task.reward_nodes.includes(nodeId)) return []
        const steps = taskStepRows(tables, task.task_id).filter((s) => s.nodeId === nodeId && s.reward)
        if (!steps.length) return []
        const rewards = grantRewards(
            tables,
            c.state,
            steps.flatMap((s) => drops.drops(s.reward, c.randomInt)),
        )
        task.reward_nodes.push(nodeId)
        // The dispatcher sends final bag, wallet, attribute and home changes
        // before the reward reply. Include any nested home level-up rewards
        // in this check and keep the full sync for other grant paths.
        if (
            !rewards.length ||
            rewards.some(
                ({ itemtype, itemid }) => itemtype !== 3 && !(itemtype === 10 && [2, 103, 1003].includes(itemid)),
            )
        )
            c.pushBefore('CSProtoSyncPlayerData', c.state.player)
        return rewards
    }
    on('TaskAccept', (c, r) => {
        const g = graphs.get(r.u32)
        ensure(!c.state.tasks.some((t) => t.task_id === r.u32), 'Task already active')
        ensure(
            g.config.canRepeat === 1 || !(c.state.taskRecords || []).some((t) => t.task_id === r.u32 && t.count > 0),
            'Task already completed',
        )
        const reason = taskAdmissionError(g, c.state, {
            tables,
            accepting: true,
            activityCatalog: c.activityCatalog,
            now: c.now,
        })
        ensure(reason === undefined, `Task prerequisites not met (task ${r.u32})`, reason)
        acceptTask(g, c.state, c.now)
        sync(c)
        return {}
    })
    on('TaskAbandon', (c, r) => {
        activeTask(c.state, r.u32)
        clearTaskRangeSignals(c.state, r.u32)
        clearWorkFoodTaskWitnesses(c.state, r.u32)
        if (c.state.pendingTaskStorySync?.task_id === r.u32) delete c.state.pendingTaskStorySync
        c.state.tasks = c.state.tasks.filter((t) => t.task_id !== r.u32)
        sync(c, { del_tasks: [r.u32], del_trace_list: [r.u32] })
        return {}
    })
    on('TaskFinish', (c, r) => {
        const graph = graphs.get(r.u32),
            key = `${r.u32}:${c.state.taskEpochs?.[r.u32] ?? 0}`,
            task = c.state.tasks.find((t) => t.task_id === r.u32)
        if (!task) {
            const receipt = c.state.taskFinishReceipts?.[key]
            ensure(receipt, 'Task is not active')
            // The receipt proves delivery; replaying its contents creates a
            // second client reward presentation on a new retry request.
            return taskRewards(tables, [], 'taskComplete')
        }
        const end = graph.nodes.get(graph.end)
        ensure(
            end?.nodeType === 50 && task.nodes.some((n) => n.node_id === graph.end),
            'Task has not reached its acknowledged end node',
        )
        // CBT3 TaskEndNode0601ff10 directly requests TaskFinish once its local
        // actions finish; it never sends TaskClientAfter for the end node.
        const rewards = commitTaskCompletion(c, graph, task)
        publishWorldLevelUnlock(c, [r.u32])
        reconcileDuelAreaProgress(c)
        const campaignWon = advanceStoryCampaignTask(c, r.u32)
        clearWorkFoodTaskWitnesses(c.state, r.u32)
        if (c.state.pendingTaskStorySync?.task_id === r.u32) delete c.state.pendingTaskStorySync
        c.push('CSProtoSyncPlayerData', c.state.player)
        sync(c, { del_tasks: [r.u32], del_trace_list: [r.u32] }, campaignWon)
        return taskRewards(tables, rewards, 'taskComplete')
    })
    on('TaskClientTrace', (c, r) => {
        const task = activeTask(c.state, r.task_id)
        if (r.is_trace) requireTaskLimits(tables, c.state, r.task_id)
        task.client_trace = !!r.is_trace
        ;(c.state.taskTraceChoices ??= {})[`${r.task_id}:${c.state.taskEpochs?.[r.task_id] ?? 0}`] = !!r.is_trace
        sync(c, r.is_trace ? { trace_id: r.task_id } : { del_trace_list: [r.task_id] })
        return {}
    })
    on('TaskNodeTargetWayPointId', (c, r) => {
        const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
        ensure(positive(r.task_id) && positive(r.node_id), 'Invalid task waypoint owner', ErrorCode.ReqParamsError)
        ensure(positive(r.waypoint_id), 'Invalid task target waypoint', ErrorCode.TaskWayPointInvalid)
        ensure(tables.find('task', r.task_id), 'Task waypoint configuration unavailable', ErrorCode.TaskConfFail)
        const graph = graphs.get(r.task_id),
            config = graph.nodes.get(r.node_id)
        ensure(config, 'Task waypoint node does not exist', ErrorCode.TaskNoNodeId)
        const configured = nodeConditions(config).some((condition) =>
            asList(condition.__type_TaskConditionBaseData?.mapData?.waypoints).some(
                (point) => point?.waypointId === r.waypoint_id,
            ),
        )
        ensure(configured, 'Waypoint is not configured on this task node', ErrorCode.TaskWayPointInvalid)
        const task = c.state.tasks.find((value) => value.task_id === r.task_id)
        if (!task) {
            const receipt = `${r.task_id}:${c.state.taskEpochs?.[r.task_id] ?? 0}`
            ensure(
                Object.hasOwn(c.state.taskFinishReceipts ?? {}, receipt),
                'Task waypoint owner is not active',
                ErrorCode.PlayerTaskNotFound,
            )
            return {} // A verified completed attempt cannot be resurrected by a late navigation report.
        }
        const node = task.nodes.find((value) => value.node_id === r.node_id)
        if (!node && task.finish_nodes.includes(r.node_id)) return {}
        ensure(node, 'Task waypoint node is not active', ErrorCode.TaskNoNodeId)
        node.target_waypoint_id = r.waypoint_id
        // Task.RefreshTaskData replaces the active node-id list. Send the
        // complete affected task,not a one-node patch or unrelated next tasks.
        // The success callback immediately reads the store,so cache data must
        // precede9884's empty response,including a repeated valid selection.
        if (c.state.pendingTaskStorySync?.task_id !== r.task_id) c.pushBefore('CSProtoTaskSync', { tasks: [task] })
        return {}
    })
    for (const [name, conditionId, parameterError] of [
        ['TaskSubmitItem', 2501, ErrorCode.SubItemParamError],
        ['TaskSubmitItemType', 2513, ErrorCode.SubmitItemTypeParamError],
        ['TaskSubmitItemChoose', 2514, ErrorCode.SubmitItemChooseParamError],
    ])
        on(name, (c, r) => {
            const submittedIndex = r.node_index ?? 0,
                submittedConfig = graphs.get(r.task_id).nodes.get(r.node_id)
            ensure(submittedConfig, 'Task submission node does not exist', ErrorCode.TaskNoNodeId)
            const submittedConditions = nodeConditions(submittedConfig)
            // Receipts identify resources within a task epoch, not the wire
            // protocol. Validate the graph before acknowledging a retry.
            ensure(
                Number.isInteger(submittedIndex) && submittedIndex >= 0 && submittedIndex < submittedConditions.length,
                'Task submission condition index is outside limits',
                ErrorCode.TaskNodeIndexLimit,
            )
            ensure(
                submittedConditions[submittedIndex].conditionId === conditionId,
                'Wrong task submission protocol',
                parameterError,
            )
            if (
                instanceDeliveryReplay(
                    c.state,
                    { taskId: r.task_id, nodeId: r.node_id, index: r.node_index ?? 0 },
                    r.items,
                )
            ) {
                const task = c.state.tasks.find((task) => task.task_id === r.task_id)
                ensure(
                    task?.nodes.some((node) => node.node_id === r.node_id) ||
                        task?.finish_nodes.includes(r.node_id) ||
                        (!task &&
                            c.state.taskRecords?.some((record) => record.task_id === r.task_id && record.count > 0)),
                    'Task submission receipt is not active/completed',
                )
                sync(c)
                return {}
            }
            if (conditionId === 2501 && !(r.items ?? []).length) {
                const graph = graphs.get(r.task_id),
                    index = r.node_index ?? 0
                const config = graph.nodes.get(r.node_id)
                ensure(config, 'Unknown fixed submission node')
                const condition = nodeConditions(config)[index]
                ensure(
                    Number.isInteger(index) && index >= 0 && condition?.conditionId === 2501,
                    'Invalid fixed submission condition',
                )
                const context = { taskId: r.task_id, nodeId: r.node_id, index }
                if (deliveryComplete(c.state, condition, context)) {
                    const task = c.state.tasks.find((task) => task.task_id === r.task_id)
                    ensure(
                        task?.nodes.some((node) => node.node_id === r.node_id) ||
                            task?.finish_nodes.includes(r.node_id) ||
                            (!task &&
                                c.state.taskRecords?.some(
                                    (record) => record.task_id === r.task_id && record.count > 0,
                                )),
                        'Task submission receipt is not active/completed',
                    )
                    sync(c)
                    return {}
                }
            }
            const { task, node } = current(c, r)
            ensure(node.client_before, 'Task node pre-action not acknowledged')
            const context = { taskId: r.task_id, nodeId: r.node_id, index: submittedIndex }
            const condition = submittedConditions[submittedIndex]
            submitTaskItems(c, condition, context, r.items)
            node.node_values[submittedIndex] = conditionValue(condition, c.state, context)
            // 9853 merges individual tasks. The transaction independently sends
            // inventory, task-item changes and other goals affected by the cost.
            if (
                c.state.pendingTaskStorySync?.task_id !== task.task_id &&
                currentTaskAvailable(tables, task.task_id) &&
                taskVisibleAtLevel(tables, c.state, task)
            )
                c.push('CSProtoTaskSync', { tasks: [task] })
            return {}
        })
    on('TaskClientBefore', (c, r) => {
        if (finished(c, r)) return {}
        const { task, node, config } = current(c, r)
        // Rebuilt/rewound nodes start with client_before=false. A retransmitted
        // Before for the same active attempt must retain its genuine witness.
        const clearedCultivation = !node.client_before && clearTaskCultivationWitnesses(c.state, r.task_id, r.node_id)
        if (!node.client_before && (clearWorkFoodTaskWitnesses(c.state, r.task_id, r.node_id) || clearedCultivation)) {
            node.node_values = nodeConditions(config).map((condition, index) =>
                conditionValue(condition, c.state, { tables, taskId: r.task_id, nodeId: r.node_id, index }),
            )
        }
        applyTaskItemActions(tables, c.state, r.task_id, r.node_id, config, 'before')
        if (applyOrganActions(c, r, config, 'before')) {
            node.node_values = nodeConditions(config).map((condition, index) =>
                conditionValue(condition, c.state, { tables, taskId: r.task_id, nodeId: r.node_id, index }),
            )
        }
        if (node.client_before) {
            reconcileTaskNpcRangeReports(c, r.task_id, r.node_id)
            sync(c, {}, true)
            return {}
        }
        node.client_before = true
        if (readDraftField(c.state, 'storyCampaign') && nodeConditions(config).some((q) => q.conditionId === 2518))
            recoverInitialDungeonKills(tables, c.state, { task, node })
        reconcileTaskRangeSignals({ ...c, push: c.pushBefore })
        reconcileTaskNpcRangeReports(c, r.task_id, r.node_id)
        sync(c, {}, true)
        return {}
    })
    on('TaskRewardNode', (c, r) => {
        const graph = graphs.get(r.task_id),
            task = activeTask(c.state, r.task_id)
        ensure(graph.nodes.has(r.node_id), 'Unknown reward node')
        ensure(
            task.finish_nodes.includes(r.node_id) || (r.node_id === graph.end && task.final_time),
            'Task reward node not finished',
        )
        const rewards = rewardNode(c, task, r.node_id)
        sync(c)
        return taskRewards(tables, rewards)
    })
    on('TaskClientCondAfter', (c, r) => {
        if (finished(c, r)) return {}
        const { graph, node, config } = current(c, r)
        reconcileClearedDungeonBefore(tables, graph, node, c.state)
        ensure(node.client_before, 'Node pre-action is not acknowledged')
        const conditions = nodeConditions(config)
        ensure(
            r.indexes.length > 0 && r.indexes.every((i) => Number.isInteger(i) && i >= 0 && i < conditions.length),
            'Invalid task condition indexes',
        )
        for (const i of new Set(r.indexes)) {
            const value = conditionValue(conditions[i], c.state, {
                tables,
                taskId: r.task_id,
                nodeId: r.node_id,
                index: i,
                worldGridActive: c.worldGridActive,
            })
            ensure(conditionSatisfied(conditions[i], value), 'Server task condition not complete')
            node.node_values[i] = value
            node.client_cond_after[i] = true
        }
        // The reply callback immediately reads TaskStore.IsEntityComplate.
        // Publish the saved flags first, including retries whose state is unchanged.
        sync(c, {}, true)
        return {}
    })
    on('TaskClientAfter', (c, r) => {
        const previous = finished(c, r)
        if (previous) {
            sync(c)
            return taskRewards(tables, [])
        }
        const { graph, task, node, config } = current(c, r)
        ensure(node.client_before, 'Node pre-action is not acknowledged')
        ensure(
            [10, 20, 30, 34, 50].includes(config.nodeType),
            'Task node type is not implemented',
            ErrorCode.FunctionClosed,
        )
        const conditions = nodeConditions(config)
        node.node_values = conditions.map((q, index) =>
            conditionValue(q, c.state, {
                tables,
                taskId: r.task_id,
                nodeId: r.node_id,
                index,
                phase: 'after',
                worldGridActive: c.worldGridActive,
            }),
        )
        // TaskEntityCreatePlayerData.StepOver(1) reports After as soon as the
        // creation page opens. The actual PlayerCustomData request arrives later.
        if (conditions.length === 1 && conditions[0].conditionId === 2505 && !node.node_values[0]) {
            c.state.pendingCharacterTask = {
                task_id: r.task_id,
                node_id: r.node_id,
                epoch: c.state.taskEpochs?.[r.task_id] ?? 0,
            }
            sync(c)
            return taskRewards(tables, [])
        }
        const branch =
            config.nodeType === 34
                ? taskBranchExit(graph, config, node, node.node_values, conditions.map(conditionTargetValue))
                : null
        if (!branch)
            ensure(
                node.node_values.every((n, i) => conditionSatisfied(conditions[i], n)),
                'Server task conditions not complete',
            )
        if (c.state.pendingCharacterTask?.task_id === r.task_id && c.state.pendingCharacterTask.node_id === r.node_id)
            delete c.state.pendingCharacterTask
        const rewards = rewardNode(c, task, r.node_id)
        applyTaskItemActions(tables, c.state, r.task_id, r.node_id, config, 'after')
        applyOrganActions(c, r, config, 'after')
        c.state.taskAfterReceipts ??= {}
        c.state.taskAfterReceipts[deliveryKey(c.state, r.task_id, r.node_id, 'after')] = rewards
        clearTaskRangeSignals(c.state, r.task_id, r.node_id)
        if (config.nodeType === 50) {
            const first = !task.final_time
            task.final_time ??= c.now
            sync(c)
            if (first) {
                if (c.taskBatch) c.taskBatch.ends.push(r.task_id)
                else c.push('CSProtoNotifyTaskEndNode', { task_id: r.task_id })
            }
            return taskRewards(tables, rewards)
        }
        const next = branch?.next ?? asList(config.nextNodeIdList)
        ensure(next.length > 0, 'Task node has no successor', ErrorCode.GameConfig)
        ensure(new Set(next).size === next.length, 'Duplicate task edges', ErrorCode.GameConfig)
        ensure(
            next.every((id) => !task.finish_nodes.includes(id)),
            'Cyclic task graph requires loop state',
            ErrorCode.GameConfig,
        )
        task.nodes = task.nodes.filter((n) => n.node_id !== r.node_id)
        clearWorkFoodTaskWitnesses(c.state, r.task_id, r.node_id)
        if (!task.finish_nodes.includes(r.node_id)) task.finish_nodes.push(r.node_id)
        if (branch) (c.state.taskBranchChoices ??= {})[deliveryKey(c.state, r.task_id, r.node_id, 'branch')] = branch
        for (const id of next)
            if (!task.nodes.some((n) => n.node_id === id)) {
                clearTaskRangeSignals(c.state, r.task_id, id)
                task.nodes.push(makeNode(graph, id, c.state, c.worldGridActive))
            }
        advancePetChoiceBranch(graph, task, c.state)
        deferTaskSyncUntilAfterStories(c.state, r.task_id, r.node_id, config)
        sync(c)
        return taskRewards(tables, rewards)
    })
    for (const suffix of ['Before', 'After', 'CondAfter'])
        on('MultiTaskClient' + suffix, (c, r) => {
            ensure(
                Array.isArray(r.task_params) && r.task_params.length > 0 && r.task_params.length <= 128,
                'Invalid task callback batch',
            )
            const seen = new Set(),
                rewards = [],
                // A retired live-edit node can require a pre-reply correction
                // even in an After batch. Preserve ordering for those callbacks.
                mixedOrder = suffix === 'After' && r.task_params.some((p) => c.state.taskLiveEditGuards?.[p.task_id]),
                batch = r.task_params.length > 1 && !mixedOrder ? batchContext(c) : c
            for (const param of r.task_params) {
                const key = `${param.task_id}:${param.node_id}`
                ensure(!seen.has(key), 'Duplicate task callback')
                seen.add(key)
                const result = handlers.get('TaskClient' + suffix)(batch, param)
                rewards.push(...(result?.rewards ?? []))
            }
            if (batch.taskBatch) {
                const { before, after, ends } = batch.taskBatch
                if (before || after) sync(c, {}, before)
                for (const task_id of ends) c.push('CSProtoNotifyTaskEndNode', { task_id })
            }
            return suffix === 'After' ? taskRewards(tables, rewards) : {}
        })
    const finishPendingCharacterTask = (c) => {
        const pending = c.state.pendingCharacterTask
        if (!pending || !c.state.characterCustomized) return
        if ((c.state.taskEpochs?.[pending.task_id] ?? 0) !== pending.epoch) {
            delete c.state.pendingCharacterTask
            return
        }
        const task = c.state.tasks.find((t) => t.task_id === pending.task_id)
        if (!task?.nodes.some((n) => n.node_id === pending.node_id)) {
            delete c.state.pendingCharacterTask
            return
        }
        handlers.get('TaskClientAfter')(c, pending)
    }
    const recoverCompletedCampaignTasks = (c) => {
        if (
            readDraftField(c.state, 'storyCampaign') ||
            readDraftField(c.state, 'entrust')?.run ||
            readDraftField(c.state, 'multiCampaign')
        )
            return []
        // A negative recovery scan is read-only. Request the original writable
        // task list only when a configured cleared-dungeon candidate exists;
        // keep its established mutation/handler ordering for the recovery path.
        const tasks = readDraftField(c.state, 'tasks')
        if (
            !tasks.some((task) => {
                if (c.state.pendingTaskStorySync?.task_id === task.task_id) return false
                const graph = graphs.get(task.task_id)
                return task.nodes.some((node) => canRecoverClearedDungeonNode(tables, graph, node, c.state))
            })
        )
            return []
        const recovered = [],
            batch = batchContext(c)
        for (const task of [...c.state.tasks]) {
            if (c.state.pendingTaskStorySync?.task_id === task.task_id) continue
            const graph = graphs.get(task.task_id)
            for (const node of [...task.nodes]) {
                if (!canRecoverClearedDungeonNode(tables, graph, node, c.state)) continue
                const conditions = nodeConditions(graph.nodes.get(node.node_id))
                if (
                    !conditions.every((condition, index) =>
                        conditionSatisfied(
                            condition,
                            conditionValue(condition, c.state, { taskId: task.task_id, nodeId: node.node_id, index }),
                        ),
                    )
                )
                    continue
                const next = asList(graph.nodes.get(node.node_id).nextNodeIdList)
                if (!next.length || next.some((id) => task.finish_nodes.includes(id))) continue
                reconcileClearedDungeonBefore(tables, graph, node, c.state)
                const request = { task_id: task.task_id, node_id: node.node_id }
                const indexes = conditions.flatMap((condition, index) =>
                    condition.conditionId === 12017 ? [index] : [],
                )
                handlers.get('TaskClientCondAfter')(batch, { ...request, indexes })
                handlers.get('TaskClientAfter')(batch, request)
                recovered.push(request)
            }
        }
        // These action-free parent nodes have no client CondAfter reply.
        // Publish only their final successors, after the return map.
        if (recovered.length) sync(c)
        return recovered
    }
    return { finishPendingCharacterTask, recoverCompletedCampaignTasks }
}
