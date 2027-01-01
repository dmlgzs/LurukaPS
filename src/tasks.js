import { clearTaskRangeSignals } from './task-range-signal-state.js'
import { reportChange } from './task-report-change.js'
import { unlockTriggeredTasks } from './task-triggers.js'
import { requestRowWrite, requestStateWrite } from './request-writes.js'
import { currentEmptyVictoryTaskChain } from './task-chain-completion.js'
import { verifiedStoryCampaignStoryClear } from './story-campaign-story-receipts.js'
import { hasHistoricalParentDungeonClear } from './story-clear-proof-migration.js'
import { ErrorCode } from './error-codes.js'
import { editStatePath } from './borrowed-state.js'
import { readDraftField } from './query-draft.js'
import { trackedRows, recordRowEdit } from './dirty-rows.js'
import { taskIdIndex } from './task-id-index.js'
import { worldView } from './world-object-draft.js'
import { mutableTaskEvents } from './task-event-state.js'
import { guideGroupComplete } from './guide-progress.js'
import { cultivatedLandTaskValue, clearTaskCultivationWitnesses } from './task-cultivated-land.js'
import { WorldObjectCatalog } from './world-objects.js'
import { deliveryComplete, deliveryKey } from './task-delivery.js'
import { taskItemSnapshot } from './task-items.js'
import fs from 'node:fs'
import path from 'node:path'
import { ensure } from './handlers/common.js'
import { guidedConditionValue, guidedRequirement } from './guided-conditions.js'
import { taskEnemyPacks } from './task-enemy-slots.js'
import { workFoodTaskConditionValue, clearWorkFoodTaskWitnesses } from './task-work-food-witness.js'
import { taskActionData, taskOverrideNodeIds } from './task-action-data.js'
import { pendingTaskOrganReset } from './task-world-state-actions.js'
import { currentTaskConfig, suspendedTaskIds } from './task-compatibility.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { worldMapUnlocked } from './world-map-unlocks.js'
import { taskAcceptStoryCompleted, taskAcceptOwnedPetGroup } from './task-acceptance.js'
import { taskPackageEligible, taskPackageRestoreRequired, packageIsolatedTaskIds } from './task-package-scope.js'
export const asList = (value) => (value == null ? [] : Array.isArray(value) ? value : [value])
const graphTables = new WeakMap()
// Asset changes take effect with a new Tables instance. Bound shared retention
// per table set by both entry count and the size of their source text.
const graphCaches = new WeakMap()
const maxTaskChars = 4 * 1024 * 1024

function freezeData(value) {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freezeData(child)
        Object.freeze(value)
    }
    return value
}

// Freezing a Map alone does not protect its entries. Keep the writable map
// private, including the third argument passed to forEach callbacks.
function readonlyNodes(nodes) {
    const reads = Object.create(null)
    for (const key of ['get', 'has', 'keys', 'values', 'entries', Symbol.iterator]) reads[key] = nodes[key].bind(nodes)
    const view = new Proxy(nodes, { get: (target, key) => reads[key] ?? target[key] })
    reads.forEach = (fn, owner) => nodes.forEach((v, k) => fn.call(owner, v, k, view))
    return Object.freeze(view)
}
export class TaskGraphs {
    #cache
    // Keep hot references for this reader even when a long scan evicts shared entries.
    #local = new Map()
    constructor(tables, directory = path.resolve(tables.dir, '../Config/Task')) {
        this.tables = tables
        this.directory = path.resolve(directory)
        this.#cache = graphCaches.get(tables)
        if (!this.#cache) graphCaches.set(tables, (this.#cache = { graphs: new Map(), chars: 0 }))
    }
    get(id) {
        ensure(Number.isInteger(id) && id > 0 && id <= 0xffffffff, 'Invalid task id')
        const local = this.#local.get(id)
        if (local) return local
        const cache = this.#cache,
            key = this.directory + '/' + id
        const hit = cache.graphs.get(key)
        if (hit) {
            cache.graphs.delete(key)
            cache.graphs.set(key, hit)
            this.#local.set(id, hit.graph)
            return hit.graph
        }
        const config = this.tables.find('task', id)
        ensure(config, 'Unknown task')
        // Only a missing current asset permits the directory-local legacy name.
        let text
        for (const prefix of ['ast_task_client_', 'task_client_']) {
            try {
                text = fs.readFileSync(path.join(this.directory, prefix + id + '.json'), 'utf8')
                break
            } catch (err) {
                if (err.code !== 'ENOENT') throw err
            }
        }
        ensure(text !== undefined, 'Task graph unavailable', ErrorCode.TaskConfFail)
        const raw = JSON.parse(text)
        ensure(raw.taskId === id, 'Mismatched task graph', ErrorCode.GameConfig)
        const nodes = new Map()
        for (const entry of asList(raw.nodes)) {
            const n = entry.__type_TaskBaseNodeData
            ensure(
                n && Number.isInteger(n.id) && n.id > 0 && !nodes.has(n.id),
                'Invalid graph node',
                ErrorCode.GameConfig,
            )
            nodes.set(n.id, n)
        }
        const start = [...nodes.values()].filter((n) => n.nodeType === 10)
        ensure(start.length === 1 && nodes.has(raw.endNodeId), 'Task graph missing start/end', ErrorCode.GameConfig)
        freezeData(raw)
        const graph = Object.freeze({
            config: freezeData(structuredClone(config)),
            dungeonId: this.tables
                .get('dungeon_task')
                .find((row) => String(row.taskIds).split('|').map(Number).includes(id))?.dungeonId,
            nodes: readonlyNodes(nodes),
            start: start[0].id,
            end: raw.endNodeId,
            requirements: Object.freeze(asList(raw.openReqContent)),
            controllers: Object.freeze(asList(raw.commonControllerData)),
            npcs: Object.freeze(asList(raw.createNpcData)),
            transports: Object.freeze(asList(raw.otherData)),
        })
        graphTables.set(graph, this.tables)
        this.#local.set(id, graph)
        if (text.length <= maxTaskChars) {
            while (cache.graphs.size >= 128 || cache.chars + text.length > maxTaskChars) {
                const oldest = cache.graphs.keys().next().value
                cache.chars -= cache.graphs.get(oldest).chars
                cache.graphs.delete(oldest)
            }
            cache.graphs.set(key, { graph, chars: text.length })
            cache.chars += text.length
        }
        return graph
    }
}
export function conditionValue(condition, state, context) {
    const base = condition.__type_TaskConditionBaseData || {}
    if (context?.taskId !== undefined && context.nodeId !== undefined && context.index !== undefined) {
        const override = readDraftField(state, 'taskGoalOverrides')?.[
            deliveryKey(state, context.taskId, context.nodeId, context.index)
        ]
        if (override !== undefined) return override
    }
    if (condition.conditionId === 2554) {
        const rule = base.__type_TaskCondMapUnlockData
        return Number(rule?.count === 1 && worldMapUnlocked(context?.tables, state, rule.mapId))
    }
    if (condition.conditionId === 2004) {
        const level = base.__type_TaskCondLevelData?.level
        ensure(Number.isInteger(level), 'Invalid level condition', ErrorCode.GameConfig)
        return state.player.basic_info.lv >= level ? 1 : 0
    }
    if (condition.conditionId === 2007) {
        const id = base.__type_TaskCondCompleteTaskData?.taskId
        ensure(Number.isInteger(id), 'Invalid task prerequisite', ErrorCode.GameConfig)
        return (readDraftField(state, 'taskRecords') || []).some((r) => r.task_id === id && r.count > 0) ? 1 : 0
    }
    if (condition.conditionId === 2521) {
        if (
            context?.nodeConfig &&
            pendingTaskOrganReset(state, context.taskId, context.nodeId, context.nodeConfig, condition)
        )
            return 0
        const d = base.__type_TaskCondEntityStatusData
        if (!d || d.status !== 1) return 0
        const obj = worldView(state)?.[`${d.sceneId}:${d.npcId}`]
        return obj && (obj.complete || obj.state_data?.step === d.status) ? 1 : 0
    }
    if (condition.conditionId === 2505) return state.characterCustomized ? 1 : 0
    if (condition.conditionId === 2504) {
        const id = base.__type_TaskCondGuideData?.guideId
        return guideGroupComplete(state, id) ? 1 : 0
    }
    if (condition.conditionId === 2507) {
        const open = base.__type_TaskCondStoryOpenTaskData
        if (!open || ![true, false, 0, 1].includes(open.isNowCreate)) return 0
        if (
            open.storyId &&
            (!taskAcceptStoryCompleted(state, open.storyId, open.storyTag ?? 0) ||
                (context?.tables && !context.tables.find('story', open.storyId)))
        )
            return 0
        const dynamic = open.isNowCreate === true || open.isNowCreate === 1
        if (
            dynamic
                ? !Number.isSafeInteger(open.npcData?.createNpcId) || open.npcData.createNpcId <= 0
                : !Number.isInteger(open.npcId) || open.npcId <= 0
        )
            return 0
        // Current GetRegisterSceneId0602e78a: dynamic NPC override owns its scene;
        // fixed NPC uses the entry scene, then mapData, then the current map.
        const scene = dynamic
            ? open.npcData.sceneId || state.world.map_id
            : open.sceneId || base.mapData?.sceneId || state.world.map_id
        if (state.world.map_id !== scene) return 0
        // rangeCheck is registered on the client's live InteractionComponent.
        // TaskAccept carries only taskId, with no interaction position or time.
        // Rechecking against static worldmap coordinates and the last saved
        // player position can reject valid automatic/range-boundary callbacks.
        if (!dynamic && context?.accepting && context.tables) {
            const npc = context.tables.find(`worldmap_${scene}`, open.npcId)
            if (!npc) return 0
        }
        return 1
    }
    if (condition.conditionId === 12017) {
        const dungeon = base.__type_TaskCondDungeonData
        const clear = readDraftField(state, 'storyCampaignClears')?.[dungeon?.dungeonId]
        return [true, 1].includes(dungeon?.isOver) && clear && clear.count >= Math.max(1, dungeon.count ?? 1) ? 1 : 0
    }
    if (condition.conditionId === 2518) {
        const cultivated = cultivatedLandTaskValue(condition, state, context)
        if (cultivated !== null) return cultivated
        const achievId = base.__type_TaskCondGuidedAchievementsData?.achievId
        return workFoodTaskConditionValue(condition, state, context, guidedConditionValue(achievId, state, context))
    }
    if (condition.conditionId === 2525) {
        const d = base.__type_TaskCondCompletePlayableData,
            finish = readDraftField(state, 'playableFinishes')?.[d?.playableId],
            scene = base.mapData?.sceneId || d?.playableData?.sceneId
        return d && finish && (!scene || finish.map_id === scene) ? 1 : 0
    }
    if (condition.conditionId === 2519 && base.__type_TaskCondPlayableIsFinishData) {
        const data = base.__type_TaskCondPlayableIsFinishData,
            finish = readDraftField(state, 'playableFinishes')?.[data.playableID],
            scene = data.sceneID || base.mapData?.sceneId
        return Number.isSafeInteger(data.playableID) &&
            data.playableID > 0 &&
            finish &&
            (!scene || finish.map_id === scene)
            ? 1
            : 0
    }
    if (condition.conditionId === 2523 && context) {
        const group = base.__type_TaskCondPetCheckData?.petId
        return Number.isInteger(group) && readDraftField(state, 'taskPetChoices')?.[context.taskId] === group ? 1 : 0
    }
    if ([1100, 2508, 2526].includes(condition.conditionId) && context)
        return (
            readDraftField(state, 'taskEvents')?.[deliveryKey(state, context.taskId, context.nodeId, context.index)] ??
            0
        )
    if (condition.conditionId === 2789 && context)
        return condition.contentType === 16500 && base.__type_TaskCondScanCountData
            ? (readDraftField(state, 'taskEvents')?.[
                  deliveryKey(state, context.taskId, context.nodeId, context.index)
              ] ?? 0)
            : 0
    if ([2501, 2513, 2514].includes(condition.conditionId)) return deliveryComplete(state, condition, context) ? 1 : 0
    if (condition.conditionId === 2519 && base.__type_TaskCondInSceneData) {
        const scene = base.__type_TaskCondInSceneData.sceneId
        if (!Number.isInteger(scene) || scene <= 0) return 0
        // For a scene condition replaced by an interaction, visiting the
        // retired scene cannot substitute for the client's NPC receipt.
        if (
            state.world.map_id === scene &&
            !(
                context?.worldGridActive &&
                reportChange(context, context.taskId, context.nodeId, context.index, condition)
            )
        )
            return 1
        if (!context) return 0
        // The node's after-actions can immediately transfer out of the target
        // scene. Retain a server-validated event/CondAfter receipt, rather than
        // revoking it when TaskClientAfter arrives from the performance scene.
        const recorded =
            readDraftField(state, 'taskEvents')?.[deliveryKey(state, context.taskId, context.nodeId, context.index)] ??
            0
        const node = readDraftField(state, 'tasks')
            ?.find((task) => task.task_id === context.taskId)
            ?.nodes.find((node) => node.node_id === context.nodeId)
        return recorded > 0 || node?.client_cond_after?.[context.index] === true ? 1 : 0
    }
    if ([1001, 2500, 2519, 2520, 2512].includes(condition.conditionId) && context) {
        const data =
            base.__type_TaskCondNPCTriggerData ??
            base.__type_TaskCondActiveNPCTriggerData ??
            base.__type_TaskCondActiveSpecialNPCTriggerData ??
            base.__type_TaskCondEnemiesGroupData ??
            base.__type_TaskCondPhotoSceneData ??
            base.__type_TaskCondWorldUnitVirtualStateData ??
            base.__type_TaskCondAreaTriggerData ??
            base.__type_TaskCondPackageDownloadCompleteData ??
            base.__type_TaskCondSignalReceiverData
        return (readDraftField(state, 'taskEvents')?.[
            deliveryKey(state, context.taskId, context.nodeId, context.index)
        ] ?? 0) >= Math.max(1, Number(data?.count) || 1)
            ? 1
            : 0
    }
    if (condition.conditionId === 2506) {
        const d = base.__type_TaskCondComplateStoryData
        return d &&
            Object.values(readDraftField(state, 'storyWatches') ?? {}).some(
                (w) => w.story_id === d.storyId && w.tag === (d.storyTag ?? 0),
            )
            ? 1
            : 0
    }
    // Server-owned event counters are not accepted from a TaskClientAfter request.
    return 0
}
export function nodeConditions(node) {
    return asList((node.__type_TaskConditionNodeData ?? node.__type_TaskConditonBranchNodeData)?.conditionList)
}
export function conditionTargetValue(condition) {
    return condition.conditionId === 2526
        ? 2
        : condition.conditionId === 2518
          ? guidedRequirement(condition.__type_TaskConditionBaseData?.__type_TaskCondGuidedAchievementsData?.achievId)
          : 1
}
export function conditionSatisfied(condition, value) {
    const optional = condition.__type_TaskConditionBaseData?.unneedCompleted
    return optional === true || optional === 1 || value >= conditionTargetValue(condition)
}
export function activeTask(state, id) {
    const task = state.tasks.find((t) => t.task_id === id)
    ensure(task, 'Task is not active')
    return task
}
export function activeNode(task, id) {
    const node = task.nodes.find((n) => n.node_id === id)
    ensure(node, 'Task node is not active')
    return node
}
export function makeNode(graph, id, state, worldGridActive = false) {
    const n = graph.nodes.get(id)
    ensure(n, 'Dangling task graph edge', ErrorCode.TaskNoNodeId)
    const conditions = nodeConditions(n)
    return {
        node_id: id,
        node_values: conditions.map((c, index) =>
            conditionValue(c, state, {
                tables: graphTables.get(graph),
                taskId: graph.config.id,
                nodeId: id,
                index,
                nodeConfig: n,
                worldGridActive,
            }),
        ),
        client_before: false,
        client_cond_after: conditions.map(() => false),
    }
}
export function petChoiceBranchTarget(graph, config, state, taskId) {
    const conditions = nodeConditions(config),
        next = asList(config.nextNodeIdList)
    if (
        config.nodeType !== 34 ||
        !conditions.length ||
        next.length !== conditions.length ||
        !conditions.every((condition) => condition.conditionId === 2523)
    )
        return null
    const matches = conditions.flatMap((condition, index) =>
        conditionValue(condition, state, { taskId, nodeId: config.id, index }) > 0 ? [index] : [],
    )
    if (matches.length !== 1) return null
    const chosen = next[matches[0]]
    ensure(graph.nodes.has(chosen), 'Invalid pet-choice branch', ErrorCode.InvalidLogic)
    return chosen
}
export function advancePetChoiceBranch(graph, task, state, edit) {
    let changed = false
    for (const node of [...task.nodes]) {
        const chosen = petChoiceBranchTarget(graph, graph.nodes.get(node.node_id), state, task.task_id)
        if (chosen === null) continue
        if (edit) task = edit()
        ensure(
            graph.nodes.has(chosen) && !task.finish_nodes.includes(chosen),
            'Invalid pet-choice branch',
            ErrorCode.InvalidLogic,
        )
        task.nodes = task.nodes.filter((n) => n.node_id !== node.node_id)
        task.finish_nodes.push(node.node_id)
        clearTaskRangeSignals(state, task.task_id, node.node_id)
        if (!task.nodes.some((n) => n.node_id === chosen)) {
            clearTaskRangeSignals(state, task.task_id, chosen)
            task.nodes.push(makeNode(graph, chosen, state))
        }
        changed = true
    }
    return changed
}

export function taskUnlocked(graph, state, context) {
    return taskAdmissionError(graph, state, context) === undefined
}
// GameEventData.IsValid gates activity guides separately from the ordinary
// task conditions. These rows can have an empty task.unlockcondition.
export function activityGuideError(graph, state, context) {
    if (graph.config.type !== 4) return
    return activityEntryError(context.activityCatalog?.guideByTask.get(graph.config.id), state, context)
}
export function activityEntryError(activity, state, { activityCatalog, now }) {
    if (!activity) return ErrorCode.NoActivityConf
    if (!Number.isSafeInteger(now)) return ErrorCode.GameConfig
    if (!activityCatalog.active(activity, state, now)) {
        if (activityCatalog.removedByCapture(state, activity.id)) return ErrorCode.ActivityNotOpen
        const w = activityCatalog.window(activity, now)
        if (now < w.start_time || now > w.end_time) return ErrorCode.ActivityTimeLimit
        return ErrorCode.ActivityConditionNone
    }
}
export function taskAdmissionError(graph, state, context) {
    if (context?.accepting) {
        const reason = activityGuideError(graph, state, context)
        if (reason !== undefined) return reason
    }
    if (!taskRequirementsMet(graph, state, context)) return ErrorCode.InvalidArgument
}
function taskRequirementsMet(graph, state, context) {
    if (!taskPackageEligible(graph.config) || taskPackageRestoreRequired(state, graph.config.id)) return false
    context = { ...context, tables: context?.tables ?? graphTables.get(graph) }
    if (graph.dungeonId && state.storyCampaign?.dungeon_id !== graph.dungeonId) return false
    const rules = String(graph.config.unlockcondition || '')
        .split('|')
        .filter(Boolean)
    return (
        rules.every((rule) => {
            const [kind, id, ...rest] = rule.split('#').map(Number)
            if (kind === 12045)
                return (
                    Number.isInteger(id) &&
                    id > 0 &&
                    rest.length === 1 &&
                    Number.isInteger(rest[0]) &&
                    rest[0] > 0 &&
                    taskNodeCompleted(state, id, rest[0])
                )
            if (kind === 2527) return rest.length === 0 && taskAcceptOwnedPetGroup(context?.tables, state, id)
            if (rest.length || !Number.isInteger(id) || id <= 0) return false
            if (kind === 2004) return readDraftField(state.player, 'basic_info').lv >= id
            if (kind === 2007)
                return (readDraftField(state, 'taskRecords') ?? []).some((t) => t.task_id === id && t.count > 0)
            return false
        }) && graph.requirements.every((req) => conditionValue(req, state, context) > 0)
    )
}
export function acceptTask(graph, state, now, initialNodes = [graph.start]) {
    const id = graph.config.id
    ensure(
        Array.isArray(initialNodes) &&
            initialNodes.length > 0 &&
            new Set(initialNodes).size === initialNodes.length &&
            initialNodes.every((id) => graph.nodes.has(id)),
        'Invalid initial task nodes',
        ErrorCode.TaskNoNodeId,
    )
    clearTaskRangeSignals(state, id)
    clearWorkFoodTaskWitnesses(state, id)
    clearTaskCultivationWitnesses(state, id)
    state.taskEpochs ??= {}
    const epochs = editStatePath(state, ['taskEpochs'])
    epochs[id] = (epochs[id] ?? 0) + 1
    const task = {
        task_id: id,
        nodes: initialNodes.map((id) => makeNode(graph, id, state)),
        finish_nodes: [],
        reward_nodes: [],
        client_trace: graph.config.type === 1,
        start_time: now,
    }
    advanceStartNodes(graph, task, state)
    if (Object.isFrozen(state.tasks)) state.tasks = state.tasks.slice()
    state.tasks.push(task)
    return task
}
export function isDevelopmentTask(config) {
    return /\[(?:dev|test)\]/i.test(String(config?.name ?? ''))
}
export function clearDevelopmentTasks(tables, state) {
    const ids = (state.tasks ?? [])
        .filter((t) => isDevelopmentTask(tables.find('task', t.task_id)))
        .map((t) => t.task_id)
    const deleted = new Set(ids)
    state.tasks = (state.tasks ?? []).filter((t) => !deleted.has(t.task_id))
    for (const field of ['pendingTaskStorySync', 'pendingTaskScene', 'pendingCharacterTask'])
        if (deleted.has(state[field]?.task_id)) delete state[field]
    const barrier = state.pendingTaskStorySync
    if (barrier?.extra?.new_task_ids)
        barrier.extra.new_task_ids = barrier.extra.new_task_ids.filter((id) => !deleted.has(id))
    // Preserve completion and reward receipts: removing a task is abandonment,
    // not a reward reset. A future acceptance creates its own new epoch.
    return [...deleted]
}
// GM batch acceptance uses the same prerequisites and initialization as TaskAccept.
// Completed repeatable tasks are excluded too: this command only accepts unfinished tasks.
export function acceptAvailableSideTasks(
    tables,
    state,
    now,
    graphs = new TaskGraphs(tables),
    { includeDev = false, activityCatalog } = {},
) {
    const active = new Set((state.tasks ?? []).map((t) => t.task_id))
    const completed = new Set((state.taskRecords ?? []).filter((t) => t.count > 0).map((t) => t.task_id))
    const candidates = [],
        unavailable = []
    for (const config of tables.get('task')) {
        if (config.type === 1 || active.has(config.id) || completed.has(config.id)) continue
        if (!includeDev && isDevelopmentTask(config)) continue
        try {
            const graph = graphs.get(config.id)
            if (taskUnlocked(graph, state, { tables, accepting: true, activityCatalog, now })) candidates.push(graph)
        } catch (error) {
            if (![ErrorCode.GameConfig, ErrorCode.TaskConfFail, ErrorCode.TaskNoNodeId, 'ENOENT'].includes(error.code))
                throw error
            unavailable.push(config.id)
        }
    }
    // Evaluate eligibility before any acceptance; accepting a prerequisite is not completing it.
    state.tasks ??= []
    for (const graph of candidates) acceptTask(graph, state, now)
    return { added: candidates.map((g) => g.config.id), unavailable }
}
// CBT3 TaskStartNode0601ff4c only sets canNextNode locally; no 9861/9862
// request is emitted. The server must expose its executable successors.
export function advanceStartNodes(graph, task, state, edit) {
    const starts = task.nodes.filter((n) => graph.nodes.get(n.node_id)?.nodeType === 10)
    if (!starts.length) return false
    if (edit) task = edit()
    for (const node of starts) {
        const next = asList(graph.nodes.get(node.node_id).nextNodeIdList)
        ensure(
            next.length > 0 && next.every((id) => graph.nodes.has(id) && graph.nodes.get(id).nodeType !== 10),
            'Invalid task entry edges',
            ErrorCode.GameConfig,
        )
        task.finish_nodes ??= []
        if (!task.finish_nodes.includes(node.node_id)) task.finish_nodes.push(node.node_id)
        task.nodes = task.nodes.filter((n) => n.node_id !== node.node_id)
        for (const id of next)
            if (!task.nodes.some((n) => n.node_id === id) && !task.finish_nodes.includes(id)) {
                clearTaskRangeSignals(state, task.task_id, id)
                task.nodes.push(makeNode(graph, id, state))
            }
    }
    return true
}
const automaticGraphs = new WeakMap()
const worldCatalogs = new WeakMap()
export function unlockAutomaticTasks(tables, state, now) {
    let graphs = automaticGraphs.get(tables)
    if (!graphs) {
        graphs = new TaskGraphs(tables)
        automaticGraphs.set(tables, graphs)
    }
    if (readDraftField(state, 'tasks') == null) state.tasks = []
    const added = []
    let active, completed, accepted
    for (const config of tables.get('task')) {
        if (
            config.autoAccept !== 1 ||
            config.canRepeat === 1 ||
            !taskPackageEligible(config) ||
            taskPackageRestoreRequired(state, config.id)
        )
            continue
        active ??= taskIdIndex(readDraftField(state, 'tasks'))
        completed ??= taskIdIndex(readDraftField(state, 'taskRecords'), true)
        if (active.has(config.id) || accepted?.has(config.id) || completed.has(config.id)) continue
        const graph = graphs.get(config.id)
        if (!taskUnlocked(graph, state)) continue
        const task = acceptTask(graph, state, now)
        accepted ??= new Set()
        accepted.add(task.task_id)
        added.push(config.id)
    }
    return [...added, ...unlockTriggeredTasks(tables, state, now, graphs)]
}
export function repairMainTaskTrace(tables, state) {
    const mains = state.tasks.filter(
        (task) => tables.find('task', task.task_id)?.type === 1 && taskVisibleAtLevel(tables, state, task),
    )
    if (mains.some((task) => task.client_trace)) return false
    const candidate = mains.find(
        (task) => state.taskTraceChoices?.[`${task.task_id}:${state.taskEpochs?.[task.task_id] ?? 0}`] !== false,
    )
    if (!candidate) return false
    candidate.client_trace = true
    return true
}
export function taskNodeCompleted(state, taskId, nodeId) {
    return taskNodeFinishedCurrentAttempt(state, taskId, nodeId)
}
function requiredTaskLevel(config) {
    const levels = String(config?.unlockcondition ?? '')
        .split('|')
        .filter((rule) => rule.startsWith('2004#'))
        .map((rule) => Number(rule.slice(5)))
    return levels.length && levels.every((level) => Number.isSafeInteger(level) && level > 0) ? Math.max(...levels) : 0
}
function visibleFromLevel(config) {
    return taskPackageEligible(config) ? requiredTaskLevel(config) : Infinity
}
export function taskVisibleAtLevel(tables, state, task) {
    const required = visibleFromLevel(tables.find('task', task.task_id))
    return !required || readDraftField(state.player, 'basic_info').lv >= required
}
function nextLevelLockedMain(tables, state, isolated) {
    const basic = readDraftField(state.player, 'basic_info')
    const level = basic.lv
    const active = taskIdIndex(readDraftField(state, 'tasks'))
    const completed = taskIdIndex(readDraftField(state, 'taskRecords'), true)
    let graphs = automaticGraphs.get(tables)
    if (!graphs) {
        graphs = new TaskGraphs(tables)
        automaticGraphs.set(tables, graphs)
    }
    const candidates = []
    for (const config of tables.get('task')) {
        if (
            config.type !== 1 ||
            config.autoAccept !== 1 ||
            config.canRepeat === 1 ||
            !taskPackageEligible(config) ||
            isolated.includes(config.id) ||
            active.has(config.id) ||
            completed.has(config.id)
        )
            continue
        const requiredLevel = requiredTaskLevel(config)
        if (level >= requiredLevel) continue
        // Evaluate the full graph at the required level. This keeps the
        // placeholder hidden until every non-level prerequisite is met.
        // Read through the original draft. Spreading it opens unrelated
        // lazy branches (inventory, world and combat) for every candidate.
        const player = Object.create(state.player, { basic_info: { value: { ...basic, lv: requiredLevel } } })
        const atRequiredLevel = Object.create(state, { player: { value: player } })
        if (taskUnlocked(graphs.get(config.id), atRequiredLevel)) candidates.push({ id: config.id, requiredLevel })
    }
    candidates.sort((a, b) => a.requiredLevel - b.requiredLevel || a.id - b.id)
    return candidates[0]?.id ?? 0
}
export function taskSnapshot(tables, state, { previousLevel } = {}) {
    const level = readDraftField(state.player, 'basic_info').lv
    const visible = [],
        trace = [],
        hidden = new Set(),
        hiddenTrace = new Set()
    const newlyVisible = previousLevel === undefined ? null : []
    const pending = state.pendingTaskStorySync?.task_id
    let main = false,
        hiddenMain
    for (const task of state.tasks) {
        const id = task.task_id,
            config = currentTaskConfig(tables, id)
        const required = config ? visibleFromLevel(config) : Infinity
        if (!config || (required && !(level >= required))) {
            hidden.add(id)
            if (task.client_trace) hiddenTrace.add(id)
            if (config?.type === 1) hiddenMain ??= id
            continue
        }
        if (config.type === 1) main = true
        if (id !== pending) visible.push(task)
        if (task.client_trace) trace.push(id)
        if (newlyVisible && required > previousLevel) newlyVisible.push(id)
    }
    const isolated = packageIsolatedTaskIds(state)
    for (const id of [...suspendedTaskIds(state), ...isolated]) {
        hidden.add(id)
        hiddenTrace.add(id)
    }
    // Current TaskStore keeps completed IDs in m_finishTask without loading
    // graphs; later current conditions may still reference historical facts.
    const taskRecords = (state.taskRecords ?? []).map((record) => ({ ...record }))
    if (state.world?.unlockAllMaps) {
        const unlockTaskIds = new Set()
        for (const area of tables.get('area'))
            for (const rule of String(area.unlockCondition ?? '')
                .split('|')
                .filter(Boolean)) {
                const [kind, taskId] = rule.split('#').map(Number)
                if ([2007, 12045].includes(kind) && Number.isInteger(taskId) && taskId > 0) unlockTaskIds.add(taskId)
            }
        for (const taskId of unlockTaskIds) {
            const record = taskRecords.find((item) => item.task_id === taskId)
            if (record) {
                record.count = Math.max(1, Number(record.count) || 0)
                record.time ??= 0
            } else taskRecords.push({ task_id: taskId, count: 1, time: 0 })
        }
    }
    return {
        // TaskSync is an incremental cache update: omit the pending story's
        // successor until completion, without deleting its existing client
        // task. Apply this to every snapshot producer, not only task RPCs.
        tasks: visible,
        ...(newlyVisible ? { new_task_ids: newlyVisible } : {}),
        ...taskItemSnapshot(state),
        del_tasks: [...hidden],
        // The client caches completed IDs. Retain zero-count rows in the save,
        // but clear their completed-ID entries using the existing sync field.
        task_records: taskRecords.filter((record) => record.count > 0),
        del_task_records: taskRecords.filter((record) => record.count === 0).map((record) => record.task_id),
        trace_list: trace,
        del_trace_list: [...hiddenTrace],
        // The client treats next_main_id as an unaccepted placeholder. An
        // accepted main must clear it, even when it is the same story ID.
        next_main_id: main ? 0 : (hiddenMain ?? nextLevelLockedMain(tables, state, isolated)),
    }
}

function storyReported(state, storyId, tag = 0) {
    return (
        state.storyIds?.includes(storyId) ||
        Object.values(readDraftField(state, 'storyWatches') ?? {}).some(
            (watch) => watch.story_id === storyId && watch.tag === tag,
        )
    )
}

export function deferTaskSyncUntilAfterStories(state, taskId, nodeId, config) {
    const node = config.__type_TaskConditionNodeData ?? config,
        stories = asList(node.afterActionList)
            .map((action) => taskActionData(action).__type_TaskOpenStoryData)
            // TaskEntityOpenStory binds PlayStoryOver to WaitFlow's end callback
            // for 0, and begin callback for 1. After already proves end for 0;
            // only a begin callback needs a separate story-completion barrier.
            .filter((story) => story?.isPlayEndCb === true || story?.isPlayEndCb === 1)
            .filter((story) => Number.isInteger(story?.storyId) && story.storyId > 0)
            .map((story) => ({ story_id: story.storyId, tag: story.storyTag ?? 0 }))
            .filter((story) => !storyReported(state, story.story_id, story.tag))
    if (!stories.length) return false
    const barrier = (state.pendingTaskStorySync ??= { task_id: taskId, node_id: nodeId, stories: [], extra: {} })
    barrier.task_id = taskId
    barrier.node_id = nodeId
    const unique = new Set(barrier.stories.map((story) => `${story.story_id}:${story.tag}`))
    for (const story of stories) {
        const key = `${story.story_id}:${story.tag}`
        if (!unique.has(key)) barrier.stories.push(story)
        unique.add(key)
    }
    return true
}

export function flushTaskSyncAfterStories(tables, state, push) {
    const barrier = state.pendingTaskStorySync
    if (!barrier || !barrier.stories.every((story) => storyReported(state, story.story_id, story.tag))) return false
    delete state.pendingTaskStorySync
    push({ ...taskSnapshot(tables, state), ...(barrier.extra ?? {}) })
    return true
}

export function hasVerifiedTaskDungeonClear(tables, state, dungeonId) {
    const clear = readDraftField(state, 'storyCampaignClears')?.[dungeonId]
    if (!clear?.count) return false
    const dungeon = tables.find('dungeon', dungeonId)
    const mapping = tables.get('dungeon_task').find((row) => row.dungeonId === dungeonId)
    const ids = String(mapping?.taskIds ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    const [kind, victoryTask] = String(dungeon?.victoryCondition ?? '')
        .split('#')
        .map(Number)
    if (kind === 2506) return verifiedStoryCampaignStoryClear(tables, state, dungeonId)
    const currentChain = currentEmptyVictoryTaskChain(tables, dungeonId)
    if ((!currentChain && kind !== 2007) || !ids.length) return false
    const terminalTask = currentChain ? currentChain.at(-1) : victoryTask
    if (ids.at(-1) !== terminalTask) return false
    const proof = clear.task_proof
    if (
        proof?.victory_task_id === terminalTask &&
        Array.isArray(proof.task_ids) &&
        proof.task_ids.length === ids.length &&
        ids.every((id, index) => proof.task_ids[index] === id)
    )
        return true
    // Old clear receipts predate task_proof. Finish response receipts are
    // durable across reentry, unlike the per-run completion record list.
    const receipted = new Set(
        Object.keys(state.taskFinishReceipts ?? {})
            .filter((key) => /^\d+:\d+$/.test(key))
            .map((key) => Number(key.split(':')[0])),
    )
    return ids.every(
        (id) =>
            receipted.has(id) || (state.taskRecords ?? []).some((record) => record.task_id === id && record.count > 0),
    )
}

function clearedDungeonNode(tables, graph, node, state) {
    const run = readDraftField(state, 'storyCampaign')
    const config = graph.nodes.get(node.node_id)
    if (config?.nodeType !== 30) return null
    const before = asList(config.__type_TaskConditionNodeData?.beforActionList || [])
    if (
        before.some(
            (action) =>
                !(
                    (action.contentType === 1400 && taskActionData(action).__type_TaskCreatNPCExportData) ||
                    (action.contentType === 1600 &&
                        action.conditionId === 2705 &&
                        taskActionData(action).__type_TaskDeleteNPCExportData)
                ),
        )
    )
        return null
    const required = nodeConditions(config).filter(
        (condition) => ![true, 1].includes(condition.__type_TaskConditionBaseData?.unneedCompleted),
    )
    if (
        !required.length ||
        required.some((condition) => {
            const data = condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData
            return (
                (data?.dungeonId && run?.dungeon_id === data.dungeonId && run.status !== 3) ||
                condition.conditionId !== 12017 ||
                ![true, 1].includes(data?.isOver) ||
                conditionValue(condition, state) < 1 ||
                !(
                    hasVerifiedTaskDungeonClear(tables, state, data.dungeonId) ||
                    hasHistoricalParentDungeonClear(tables, state, data.dungeonId)
                )
            )
        })
    )
        return null
    return config
}

export function reconcileClearedDungeonBefore(tables, graph, node, state) {
    if (node.client_before || !clearedDungeonNode(tables, graph, node, state)) return false
    node.client_before = true
    return true
}

export function canRecoverClearedDungeonNode(tables, graph, node, state) {
    const config = clearedDungeonNode(tables, graph, node, state)
    if (!config) return false
    const data = config.__type_TaskConditionNodeData
    if (asList(data.afterActionList || []).length || asList(data.taskCondAfterActionList || []).length) return false
    return nodeConditions(config).every((condition) => {
        const map = condition.__type_TaskConditionBaseData?.mapData?.sceneId
        return !map || map === state.world.map_id
    })
}

export function reconcileTaskBefore(tables, graph, task, node, state) {
    if (node.client_before) return false
    if (reconcileClearedDungeonBefore(tables, graph, node, state)) return true
    const config = graph.nodes.get(node.node_id),
        actions = asList(config?.__type_TaskConditionNodeData?.beforActionList)
    if (
        config?.nodeType !== 30 ||
        actions.length !== 2 ||
        asList(config.__type_TaskConditionNodeData?.afterActionList).length
    )
        return false
    const point = actions[0] && taskActionData(actions[0]).__type_TaskTransferBaseData?.transferPointId
    if (!point || !taskActionData(actions[1]).__type_TaskCreatNPCExportData || state.world.point_id !== point)
        return false
    const birth = tables.find('world_borthpos', point)
    if (birth?.cityId !== state.world.map_id) return false
    const conditions = nodeConditions(config)
    if (
        !conditions.length ||
        !conditions.every((condition, index) => conditionSatisfied(condition, node.node_values[index] ?? 0))
    )
        return false
    node.client_before = true
    return true
}

function recordTaskEvent(state, key) {
    if (readDraftField(state, 'taskEvents')?.[key] === 1) return
    mutableTaskEvents(state)[key] = 1
    requestStateWrite(state, 'taskEvents')
}
function sameValues(values, saved) {
    if (values.length === saved?.length && values.every((value, i) => value === saved[i])) return true
    return JSON.stringify(values) === JSON.stringify(saved)
}
export function refreshTaskProgress(tables, state, worldGridActive = false) {
    let graphs = automaticGraphs.get(tables)
    if (!graphs) {
        graphs = new TaskGraphs(tables)
        automaticGraphs.set(tables, graphs)
    }
    const changed = [],
        source = readDraftField(state, 'tasks')
    // Borrowed until a task really changes.
    let rows = source
    for (let i = 0; i < rows.length; i++) {
        let task = rows[i]
        const graph = graphs.get(task.task_id)
        // v5 combat drafts can borrow completed snapshot rows. Detach the
        // specific task before a graph transition or a verified node edit.
        function edit() {
            if (rows === source && !trackedRows(source)) {
                rows = state.tasks
                task = rows[i]
            }
            if (Object.isFrozen(rows)) state.tasks = rows = rows.slice()
            if (Object.isFrozen(task)) {
                task = rows[i] = structuredClone(task)
            }
            recordRowEdit(source, rows, i)
            return task
        }
        let dirty = advanceStartNodes(graph, task, state, edit)
        if (advancePetChoiceBranch(graph, task, state, edit)) dirty = true
        for (const node of task.nodes)
            nodeConditions(graph.nodes.get(node.node_id)).forEach((q, index) => {
                if (q.conditionId === 2500 && node.client_before) {
                    const base = q.__type_TaskConditionBaseData ?? {},
                        d = base.__type_TaskCondBattleTriggerData
                    if (!d || d.checkNameType !== 5 || d.count !== 1 || state.combat?.map_id !== state.world.map_id)
                        return
                    if (base.mapData?.sceneId !== state.world.map_id) {
                        const run = readDraftField(state, 'storyCampaign')
                        // Current dungeon-only graphs can leave their scene unset.
                        // Bind that zero only to the active, declared dungeon-task
                        // context; it is not a wildcard for ordinary task worlds.
                        if (
                            base.mapData?.sceneId !== 0 ||
                            run?.status !== 2 ||
                            run.map_id !== state.world.map_id ||
                            !Array.isArray(run.scenes) ||
                            !run.scenes.includes(state.world.map_id) ||
                            !Array.isArray(run.task_ids) ||
                            !run.task_ids.includes(task.task_id)
                        )
                            return
                        const mapping = tables.get('dungeon_task').find((row) => row.dungeonId === run.dungeon_id)
                        if (
                            !String(mapping?.taskIds ?? '')
                                .split('|')
                                .map(Number)
                                .includes(task.task_id)
                        )
                            return
                    }
                    let world = worldCatalogs.get(tables)
                    if (!world) {
                        world = new WorldObjectCatalog(tables)
                        worldCatalogs.set(tables, world)
                    }
                    const row = world.find('worldmap_' + state.world.map_id, d.npcId),
                        group = row && tables.find('world_enemy_group', row.expandId),
                        enemies = String(group?.enemyList ?? '')
                            .split('|')
                            .filter(Boolean)
                    if (
                        enemies.length &&
                        enemies.every((_, slot) => {
                            const uuid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(d.npcId)).toString(),
                                e = readDraftField(state.combat, 'entities')[uuid]
                            return e?.object_id === d.npcId && e.slot === slot && e.hp === 0
                        })
                    ) {
                        recordTaskEvent(state, deliveryKey(state, task.task_id, node.node_id, index))
                    }
                    return
                }
                if (q.conditionId === 2519 && node.client_before) {
                    const base = q.__type_TaskConditionBaseData ?? {},
                        data = base.__type_TaskCondEnemiesGroupData
                    if (
                        data?.useExistEnemy &&
                        data.createNpcId > 0 &&
                        state.combat?.map_id === state.world.map_id &&
                        !readDraftField(state, 'taskEvents')?.[deliveryKey(state, task.task_id, node.node_id, index)]
                    ) {
                        // Existing task units live in a CreateBattleUnit controller,
                        // not this condition's enemiesDatas. Client group-removal
                        // callbacks may be absent; verify every configured slot.
                        const groups = graph.controllers
                            .filter((controller) => taskOverrideNodeIds(controller).includes(node.node_id))
                            .flatMap((controller) =>
                                asList(controller.__type_TaskCreateBattleUnitDataController?.enemiesDatas),
                            )
                            .filter(
                                (group) =>
                                    group?.createNpcId === data.createNpcId && group.sceneId === state.world.map_id,
                            )
                        const complete =
                            groups.length > 0 &&
                            groups.every((group) => {
                                const packs = taskEnemyPacks(tables, group)
                                return (
                                    packs.length > 0 &&
                                    packs.every((pack, slot) => {
                                        const uuid = (
                                            (4n << 56n) |
                                            (BigInt(slot) << 32n) |
                                            BigInt(group.createNpcId)
                                        ).toString()
                                        const entity = readDraftField(state.combat, 'entities')[uuid]
                                        return (
                                            entity?.object_id === group.createNpcId &&
                                            entity.slot === slot &&
                                            entity.pack_id === pack &&
                                            entity.hp === 0
                                        )
                                    })
                                )
                            })
                        if (complete) {
                            recordTaskEvent(state, deliveryKey(state, task.task_id, node.node_id, index))
                        }
                    }
                }
                if (q.conditionId !== 2520 || !node.client_before) return
                const data = q.__type_TaskConditionBaseData?.__type_TaskCondEnemiesGroupData,
                    groups = asList(data?.enemiesDatas)
                if (!groups.length || state.combat?.map_id !== state.world.map_id) return
                const complete = groups.every((group) => {
                    if (group.sceneId !== state.world.map_id) return false
                    const id = group.createNpcId,
                        enemies = taskEnemyPacks(tables, group)
                    return (
                        enemies.length > 0 &&
                        enemies.every((pack, slot) => {
                            const uuid = ((4n << 56n) | (BigInt(slot) << 32n) | BigInt(id)).toString()
                            const e = readDraftField(state.combat, 'entities')[uuid]
                            return e?.object_id === id && e.slot === slot && e.pack_id === pack && e.hp === 0
                        })
                    )
                })
                if (complete) {
                    recordTaskEvent(state, deliveryKey(state, task.task_id, node.node_id, index))
                }
            })
        for (let n = 0; n < task.nodes.length; n++) {
            const node = task.nodes[n]
            const values = nodeConditions(graph.nodes.get(node.node_id)).map((q, index) =>
                conditionValue(q, state, {
                    tables,
                    taskId: task.task_id,
                    nodeId: node.node_id,
                    index,
                    nodeConfig: node.client_before ? undefined : graph.nodes.get(node.node_id),
                    worldGridActive,
                }),
            )
            if (!sameValues(values, node.node_values)) {
                edit().nodes[n].node_values = values
                dirty = true
            }
        }
        for (let n = 0; n < task.nodes.length; n++) {
            const node = task.nodes[n]
            if (node.client_before) continue
            if (
                reconcileTaskBefore(
                    tables,
                    graph,
                    task,
                    Object.isFrozen(task) || rows === source ? { ...node } : node,
                    state,
                )
            ) {
                edit().nodes[n].client_before = true
                dirty = true
            }
        }
        if (dirty) {
            changed.push(task)
            requestRowWrite(state, 'tasks', task, task.task_id)
        }
    }
    return changed
}
