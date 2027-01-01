import { petView } from './roster-draft.js'
import reportChanges from '../configs/task-report-changes.json' with { type: 'json' }
import { deferTaskNpcRangeReport } from './task-npc-range-reports.js'
import { receiveTaskRangeReport } from './task-range-signals.js'
import { ErrorCode } from './error-codes.js'
import { mutableTaskEvents } from './task-event-state.js'
import {
    TaskGraphs,
    activeTask,
    nodeConditions,
    conditionValue,
    reconcileTaskBefore,
    taskVisibleAtLevel,
} from './tasks.js'
import { deliveryKey } from './task-delivery.js'
import { skippedTaskReplay } from './task-dungeon-skip-receipts.js'
import { ensure } from './handlers/common.js'
import {
    validateTaskRangeEvent,
    validateTaskPlayableStepEvent,
    validateTaskScanEvent,
} from './task-condition-events.js'

// Current TaskStore0601c760 sends [target,task,node,index,1],not generic telemetry.
const indexed = new Set([1001, 2519, 2520, 2512, 2789])
const catalogs = new WeakMap()
function ownsFractalPet(c, data) {
    const petTables = Object.fromEntries(
        ['pet_rank', 'world_enemy_group', 'enemy'].map((name) => [name, c.tables.get(name)]),
    )
    const groupId = data.enemyData?.__type_TaskEnemiesOverrideData?.enemiesGroupId
    const group = petTables.world_enemy_group.find((r) => r.id === groupId),
        ids = String(group?.enemyList ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number)
    ensure(ids.length === 1, 'Task catch pet group unavailable', ErrorCode.GameConfig)
    const petId = petTables.enemy.find((r) => r.id === ids[0])?.petId,
        customized = c.tables.find('pet_customized', petId),
        // Current TaskPetConditionHelper0602f203 probes pet_customized by
        // key before resolving pet_rank; owned profiles use the base species.
        basePetId = customized ? customized.petId : petId,
        petGroup = petTables.pet_rank.find((r) => r.petId === basePetId)?.petGroup
    ensure(Number.isInteger(petGroup) && petGroup > 0, 'Task catch pet configuration unavailable', ErrorCode.GameConfig)
    return petView(c.state).some((p) =>
        petTables.pet_rank.some((r) => r.petId === p.config_id && r.petGroup === petGroup),
    )
}
// TaskDerivedIdUtility.ToServerId is used by active NPC, enemy group and
// fractal capture senders. The enclosing task/node/index stays authoritative.
function serverNpcId(id) {
    return Number.isSafeInteger(id) && id > 999999999 ? id % 1000 : id
}
function scopedConditionMatches(condition, event, args) {
    if (condition.conditionId !== event.key) return false
    const base = condition.__type_TaskConditionBaseData
    if (event.key === 2508) return !!base?.__type_TaskCondOpenPageData
    const data = base?.__type_TaskCondFractalPetCatchData
    return !!data && data.uniKey === args[2] && serverNpcId(data.enemyData?.createNpcId ?? 0) === args[1]
}
function completedScopedEvent(state, task, graph, event, args) {
    const stage = event.key === 2526 ? args[3] : 1
    // Only the current attempt's finished nodes qualify while a task is active.
    // A previous completion record must not authorize a reset attempt.
    const nodes = task ? (task.finish_nodes ?? []) : graph.nodes.keys()
    for (const nodeId of nodes) {
        const conditions = nodeConditions(graph.nodes.get(nodeId))
        for (let index = 0; index < conditions.length; index++) {
            const condition = conditions[index]
            if (!scopedConditionMatches(condition, event, args)) continue
            const receipt = state.taskEvents?.[deliveryKey(state, args[0], nodeId, index)]
            if (Number.isInteger(receipt) && receipt >= stage) return true
            // Optional page listeners may finish after the mandatory conditions
            // have already committed the node. Acknowledge without crediting it.
            if (event.key === 2508 && [true, 1].includes(condition.__type_TaskConditionBaseData.unneedCompleted))
                return true
        }
    }
    return false
}
function recordScopedEvent(c, r, graphs) {
    const a = r.args ?? [],
        fractal = r.key === 2526
    ensure(
        a.length === (fractal ? 4 : 2) && a.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff),
        'Invalid task event arguments',
    )
    const task = c.state.tasks?.find((entry) => entry.task_id === a[0]),
        completed = c.state.taskRecords?.some((entry) => entry.task_id === a[0] && entry.count > 0)
    ensure(task || completed, 'Task is not owned', ErrorCode.PlayerTaskNotFound)
    const graph = graphs.get(a[0]),
        matches = []
    ensure(fractal ? [1, 2].includes(a[3]) : a[1] === 1, 'Invalid task event stage')
    let unready = false
    for (const node of task?.nodes ?? []) {
        nodeConditions(graph.nodes.get(node.node_id)).forEach((q, index) => {
            if (!scopedConditionMatches(q, r, a)) return
            if (!node.client_before) {
                unready = true
                return
            }
            matches.push({ node, q, index })
        })
    }
    if (!matches.length && !unready && completedScopedEvent(c.state, task, graph, r, a)) return true
    ensure(matches.length === 1, 'Task event has no unique active condition')
    const { node, q, index } = matches[0],
        base = q.__type_TaskConditionBaseData,
        d = base.__type_TaskCondFractalPetCatchData
    const map = base.mapData?.sceneId || d?.enemyData?.sceneId
    ensure(!map || map === c.state.world.map_id, 'Task event is in a different map')
    if (fractal && a[3] === 2) ensure(ownsFractalPet(c, d), 'Required task pet is not owned')
    const key = deliveryKey(c.state, task.task_id, node.node_id, index),
        events = mutableTaskEvents(c.state)
    events[key] = Math.max(events[key] ?? 0, fractal ? a[3] : 1)
    node.node_values[index] = conditionValue(q, c.state, { taskId: task.task_id, nodeId: node.node_id, index })
    if (taskVisibleAtLevel(c.tables, c.state, task)) c.push('CSProtoTaskSync', { tasks: [task] })
    return true
}
function timeReportMatches(data, hour) {
    if (!data || ![0, 1, 2, 3].includes(data.checkNameType)) return false
    if (data.checkNameType === 3) return hour === 0 && data.delayTime >= 0
    const start = data.checkNameType === 1 ? 0 : data.startTime
    const end = data.checkNameType === 0 ? 48 : data.endTime
    return (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        end <= 48 &&
        end > start &&
        hour >= start &&
        hour < end
    )
}

function recordIndexedTimeEvent(c, r, graphs) {
    const args = r.args
    ensure(
        args.length === 4 &&
            args.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff) &&
            args[0] > 0 &&
            args[1] > 0 &&
            args[3] === 1,
        'Invalid indexed task time event arguments',
        ErrorCode.InvalidArgument,
    )
    const [taskId, nodeId, index] = args
    const task = c.state.tasks?.find((entry) => entry.task_id === taskId)
    const completed = c.state.taskRecords?.some((entry) => entry.task_id === taskId && entry.count > 0)
    ensure(task || completed, 'Task is not owned', ErrorCode.PlayerTaskNotFound)
    ensure(c.tables.find('task', taskId), 'Task time definition is missing', ErrorCode.TaskConfFail)
    const graph = graphs.get(taskId),
        config = graph.nodes.get(nodeId)
    ensure(config, 'Task time node does not exist', ErrorCode.TaskNoNodeId)
    const conditions = nodeConditions(config)
    ensure(index < conditions.length, 'Task time condition index is outside limits', ErrorCode.TaskNodeIndexLimit)
    const condition = conditions[index]
    ensure(
        condition.conditionId === 1100,
        'Indexed time report targets another condition type',
        ErrorCode.InvalidArgument,
    )
    const data = condition.__type_TaskConditionBaseData?.__type_TaskCondTimeTriggerData
    ensure(data, 'Task time configuration is missing', ErrorCode.GameConfig)
    ensure([0, 1, 2, 3].includes(data.checkNameType), 'Unsupported task time condition', ErrorCode.FunctionClosed)
    if (data.checkNameType === 3)
        ensure(
            Number.isFinite(data.delayTime) && data.delayTime >= 0,
            'Task delay configuration is invalid',
            ErrorCode.GameConfig,
        )
    else {
        const start = data.checkNameType === 1 ? 0 : data.startTime
        const end = data.checkNameType === 0 ? 48 : data.endTime
        ensure(
            Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= 48 && end > start,
            'Task time range configuration is invalid',
            ErrorCode.GameConfig,
        )
    }
    if (data.isJumpDay)
        ensure(
            Number.isInteger(data.jumpDay) && data.jumpDay >= 0,
            'Task day configuration is invalid',
            ErrorCode.GameConfig,
        )
    // Late callbacks only acknowledge already-owned completion; they never
    // recreate progress or rewards for a different active node/attempt.
    if (completed || task.finish_nodes?.includes(nodeId)) return true
    const node = task.nodes.find((entry) => entry.node_id === nodeId)
    ensure(node, 'Task time node is not active', ErrorCode.InvalidArgument)
    ensure(node.client_before, 'Task time pre-action is not acknowledged', ErrorCode.InvalidArgument)
    const key = deliveryKey(c.state, taskId, nodeId, index)
    if (c.state.taskEvents?.[key]) return true
    // Current TimeTrigger0602e7c6 checks local days/hour/delay before sending
    // TaskStore0601c6ad [task,node,index,1]. No hour or day is present on wire;
    // do not infer either from WorldTimeSync or guess a unique active timer.
    mutableTaskEvents(c.state)[key] = 1
    ;(c.state.taskTimeReports ??= {})[key] = {
        format: 'indexed',
        task_id: taskId,
        node_id: nodeId,
        index,
        count: 1,
        time: c.now,
    }
    node.node_values[index] = conditionValue(condition, c.state, { taskId, nodeId, index })
    if (taskVisibleAtLevel(c.tables, c.state, task)) c.push('CSProtoTaskSync', { tasks: [task] })
    return true
}

function recordTimeEvent(c, r, graphs) {
    if (r.args?.length === 4) return recordIndexedTimeEvent(c, r, graphs)
    // Retained CBT3 hour-only compatibility and its historical cache recovery.
    const [hour, count, ...extra] = r.args ?? []
    ensure(
        !extra.length && Number.isInteger(hour) && hour >= 0 && hour < 24 && count === 1,
        'Invalid task time event arguments',
    )
    const matches = []
    let hasTimeNode = false
    for (const task of c.state.tasks ?? [])
        for (const node of task.nodes) {
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).forEach((q, index) => {
                const data = q.__type_TaskConditionBaseData?.__type_TaskCondTimeTriggerData
                if (q.conditionId !== 1100) return
                hasTimeNode = true
                if (timeReportMatches(data, hour)) matches.push({ task, node, q, index })
            })
        }
    if (!matches.length && Object.values(c.state.taskTimeReports ?? {}).some((report) => report.hour === hour))
        return true
    if (!hasTimeNode) return false
    ensure(matches.length === 1, 'Task time event has no unique active condition')
    const { task, node, q, index } = matches[0]
    const key = deliveryKey(c.state, task.task_id, node.node_id, index)
    if (c.state.taskEvents?.[key]) return true
    // The client checks elapsed task days/jumpDay before emitting this report.
    // ReqDoTaskStep carries only [passHour,1], not taskId/day; route it only
    // when one active configured time condition matches. WorldTimeSync alone
    // cannot attest that tomorrow was selected or the local delay elapsed.
    mutableTaskEvents(c.state)[key] = 1
    ;(c.state.taskTimeReports ??= {})[key] = { hour, time: c.now }
    node.node_values[index] = conditionValue(q, c.state, { taskId: task.task_id, nodeId: node.node_id, index })
    if (taskVisibleAtLevel(c.tables, c.state, task)) c.push('CSProtoTaskSync', { tasks: [task] })
    return true
}

export function recoverCachedTaskTimeEvent(c) {
    const graphs = new TaskGraphs(c.tables)
    const active = (c.state.tasks ?? []).filter((task) =>
        task.nodes.some((node) =>
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).some((q) => q.conditionId === 1100),
        ),
    )
    if (active.length !== 1) return false
    const task = active[0],
        graph = graphs.get(task.task_id)
    // A generic cache has no task ID. Recover only the first time condition
    // of this task epoch, with no already-finished timer to confuse it with.
    if ((task.finish_nodes ?? []).some((id) => nodeConditions(graph.nodes.get(id)).some((q) => q.conditionId === 1100)))
        return false
    const event = [...(c.state.clientBehaviour ?? [])]
        .reverse()
        .find(
            (record) =>
                record.key === 1100 &&
                record.args?.length === 2 &&
                record.time >= (task.start_time ?? Infinity) &&
                record.time <= c.now,
        )
    if (!event) return false
    // An already completed timer quest after this cached report makes its
    // original owner uncertain. Do not credit the active task in that case.
    try {
        if (
            (c.state.taskRecords ?? []).some(
                (record) =>
                    record.time >= event.time &&
                    [...graphs.get(record.task_id).nodes.values()].some((node) =>
                        nodeConditions(node).some((q) => q.conditionId === 1100),
                    ),
            )
        )
            return false
    } catch {
        return false
    }
    try {
        return recordTimeEvent({ ...c, push: () => {} }, event, graphs)
    } catch {
        return false
    }
}
export function virtualStateReportTarget(data) {
    return data?.createNpcId > 0 ? data.createNpcId : data?.worldMapId
}
// Only adapt the client-owned 9904 tuple. Graph edges, completion receipts
// and rewards continue to use the loaded task. A table update invalidates
// the adaptation once the original condition is no longer present.
function reportChange(c, task, node, index, condition) {
    if (!c.worldGridActive || condition?.conditionId !== 2519) return
    const rule = reportChanges[task + ':' + node + ':' + index]
    if (!rule || rule.from.type !== condition.contentType) return
    const base = condition.__type_TaskConditionBaseData
    if (base?.conditionInfoId !== rule.info || !!base.unneedCompleted !== rule.optional) return
    const scene = base.__type_TaskCondInSceneData
    const npc = base.__type_TaskCondActiveNPCTriggerData
    const target = scene?.sceneId ?? (npc?.isNowCreate ? npc.npcData?.createNpcId : npc?.createNpcId)
    const map = scene?.sceneId ?? (base.mapData?.sceneId || npc?.npcData?.sceneId || 0)
    if (target === rule.from.target && map === rule.from.map) return rule.to
}
function isLateOptionalNpc(condition, target, change) {
    const base = condition?.__type_TaskConditionBaseData
    if (![true, 1].includes(base?.unneedCompleted)) return false
    const npc = base.__type_TaskCondNPCTriggerData
    const active = base.__type_TaskCondActiveNPCTriggerData ?? base.__type_TaskCondActiveSpecialNPCTriggerData
    const expected =
        change?.target ??
        npc?.npcId ??
        serverNpcId(active?.isNowCreate ? active.npcData?.createNpcId : active?.createNpcId)
    return Number.isSafeInteger(expected) && expected > 0 && expected === target
}
export function recordTaskBehaviour(c, r) {
    if (!indexed.has(r.key) && ![1100, 2508, 2526].includes(r.key)) return false
    let graphs = catalogs.get(c.tables)
    if (!graphs) {
        graphs = new TaskGraphs(c.tables)
        catalogs.set(c.tables, graphs)
    }
    if (r.key === 1100) return recordTimeEvent(c, r, graphs)
    if (!indexed.has(r.key)) return recordScopedEvent(c, r, graphs)
    const a = r.args ?? [],
        photo = r.key === 2512
    ensure(a.length === (photo ? 4 : 5) && a.every(Number.isInteger), 'Invalid task event arguments')
    const [target, taskId, nodeId, index, count] = photo ? [0, ...a] : a
    ensure(count === 1, 'Invalid task event count')
    const graph = graphs.get(taskId)
    const previousTask = c.state.tasks?.find((task) => task.task_id === taskId)
    if (!previousTask && c.state.taskRecords?.some((record) => record.task_id === taskId && record.count > 0)) {
        const completed = nodeConditions(graph.nodes.get(nodeId))[index]
        if (completed?.conditionId === r.key && skippedTaskReplay(c.state, taskId)) return true
        if (
            completed?.conditionId === r.key &&
            isLateOptionalNpc(completed, target, reportChange(c, taskId, nodeId, index, completed))
        )
            return true
    }
    const task = activeTask(c.state, taskId),
        node = task.nodes.find((n) => n.node_id === nodeId)
    if (!node && task.finish_nodes.includes(nodeId)) {
        const completed = nodeConditions(graph.nodes.get(nodeId))[index]
        ensure(
            completed?.conditionId === r.key &&
                ((c.state.taskEvents?.[deliveryKey(c.state, taskId, nodeId, index)] ?? 0) > 0 ||
                    !!completed.__type_TaskConditionBaseData?.__type_TaskCondInSceneData ||
                    isLateOptionalNpc(completed, target, reportChange(c, taskId, nodeId, index, completed)) ||
                    (completed.__type_TaskConditionBaseData?.__type_TaskCondPlayableIsFinishData &&
                        conditionValue(completed, c.state, { taskId, nodeId, index }) > 0)),
            'Task event was not previously completed',
        )
        return true
    }
    ensure(node, 'Task node is not active')
    // The node is already active in server state; client_before acknowledges
    // its preceding actions and may arrive after a queued interaction event.
    // Recording this event does not acknowledge those actions or advance a node.
    const condition = nodeConditions(graph.nodes.get(nodeId))[index]
    ensure(condition && condition.conditionId === r.key, 'Task event condition mismatch')
    const base = condition.__type_TaskConditionBaseData ?? {}
    const scene = base.__type_TaskCondInSceneData
    const playable = base.__type_TaskCondPlayableIsFinishData
    const areaTrigger = base.__type_TaskCondAreaTriggerData
    const rangeTrigger = base.__type_TaskCondRangeTriggerData
    const playableStep = base.__type_TaskCondPlayableStepData
    const virtualState = base.__type_TaskCondWorldUnitVirtualStateData
    const scan = base.__type_TaskCondScanCountData
    const data =
        scene ??
        playable ??
        virtualState ??
        areaTrigger ??
        rangeTrigger ??
        playableStep ??
        base.__type_TaskCondNPCTriggerData ??
        base.__type_TaskCondActiveNPCTriggerData ??
        base.__type_TaskCondActiveSpecialNPCTriggerData ??
        base.__type_TaskCondEnemiesGroupData ??
        base.__type_TaskCondPhotoSceneData ??
        scan ??
        base.__type_TaskCondPackageDownloadCompleteData ??
        base.__type_TaskCondSignalReceiverData
    ensure(
        data,
        `Task event configuration unavailable (${taskId}/${nodeId}/${index}, content ${condition.contentType})`,
        ErrorCode.GameConfig,
    )
    if (scan || r.key === 2789)
        ensure(
            scan && r.key === 2789 && condition.contentType === 16500,
            'Invalid task scan condition',
            ErrorCode.GameConfig,
        )
    if (virtualState)
        ensure(
            condition.contentType === 16660 &&
                r.key === 2519 &&
                Number.isSafeInteger(virtualState.worldMapId) &&
                virtualState.worldMapId > 0 &&
                typeof virtualState.virtualState === 'string' &&
                virtualState.virtualState.length > 0,
            'Invalid world virtual-state condition',
            ErrorCode.GameConfig,
        )
    const area = areaTrigger ? c.tables.find('world_area_unit_define', areaTrigger.configId) : null
    if (areaTrigger)
        ensure(
            condition.contentType === 16350 &&
                r.key === 2519 &&
                area &&
                Number.isInteger(area.sceneId) &&
                area.sceneId > 0,
            'Task area trigger configuration unavailable',
            ErrorCode.GameConfig,
        )
    // The exported NPC-trigger payload calls its storyId `sceneId`; the CBT3
    // TaskCondNPCTriggerData/TaskCondActiveNPCTriggerData classes confirm that
    // field identifies a story, not a world map. Use only actual map fields.
    const npc = base.__type_TaskCondNPCTriggerData,
        activeNpc = base.__type_TaskCondActiveNPCTriggerData ?? base.__type_TaskCondActiveSpecialNPCTriggerData
    const change = reportChange(c, taskId, nodeId, index, condition)
    const map =
        change?.map ??
        area?.sceneId ??
        scene?.sceneId ??
        (playable?.sceneID ||
            playableStep?.sceneID ||
            base.mapData?.sceneId ||
            activeNpc?.npcData?.sceneId ||
            (!npc && !activeNpc ? data.sceneId || data.enemiesDatas?.sceneId : 0))
    ensure(!map || map === c.state.world.map_id, 'Task event is in a different map')
    if (!photo) {
        const expected =
            change?.target ??
            scene?.sceneId ??
            (playable || playableStep
                ? (playable ?? playableStep).playableID
                : scan
                  ? 0
                  : virtualState
                    ? virtualStateReportTarget(virtualState)
                    : base.__type_TaskCondSignalReceiverData
                      ? data.signalType
                      : base.__type_TaskCondPackageDownloadCompleteData
                        ? 0xffffffff
                        : r.key === 1001
                          ? data.npcId
                          : r.key === 2519 && data.isNowCreate
                            ? data.npcData?.createNpcId
                            : data.createNpcId)
        const reportedId = activeNpc || base.__type_TaskCondEnemiesGroupData ? serverNpcId(expected) : expected
        ensure(Number.isSafeInteger(reportedId) && reportedId === target, 'Task event target mismatch')
    }
    if (scan) validateTaskScanEvent(c, scan, c.state.taskEvents?.[deliveryKey(c.state, taskId, nodeId, index)] ?? 0)
    if (playable)
        ensure(
            conditionValue(condition, c.state, { taskId, nodeId, index }) > 0,
            'Playable has no matching server completion record',
        )
    if (rangeTrigger || playableStep) {
        ensure(
            r.key === 2519 && condition.contentType === (rangeTrigger ? 16370 : 16650),
            'Invalid typed task event configuration',
            ErrorCode.GameConfig,
        )
        if (rangeTrigger) {
            ensure(
                Number.isSafeInteger(base.mapData?.sceneId) && base.mapData.sceneId > 0,
                'Task range scene configuration unavailable',
                ErrorCode.GameConfig,
            )
            if (deferTaskNpcRangeReport(c, task, graph, node, index, condition)) return true
            const inside = validateTaskRangeEvent(
                c,
                task,
                rangeTrigger,
                c.state.taskEvents?.[deliveryKey(c.state, taskId, nodeId, index)] ?? 0,
                { graph, node },
            )
            if (!receiveTaskRangeReport(c, task, rangeTrigger, node, index, inside)) return true
        } else
            validateTaskPlayableStepEvent(
                c,
                playableStep,
                c.state.taskEvents?.[deliveryKey(c.state, taskId, nodeId, index)] ?? 0,
            )
    }
    // These reports attest client-owned interactions. They cannot grant items or
    // bypass exact-item submission, account-level or other server-owned conditions.
    const key = deliveryKey(c.state, taskId, nodeId, index),
        events = mutableTaskEvents(c.state)
    const required = Math.max(1, Number(data.count) || 1)
    ensure(
        Number.isSafeInteger(required) && required <= 0xffffffff,
        'Invalid task event requirement',
        ErrorCode.GameConfig,
    )
    events[key] = Math.min(required, (events[key] ?? 0) + 1)
    node.node_values[index] = conditionValue(condition, c.state, { taskId, nodeId, index })
    reconcileTaskBefore(c.tables, graph, task, node, c.state)
    if (taskVisibleAtLevel(c.tables, c.state, task)) c.push('CSProtoTaskSync', { tasks: [task] })
    return true
}
