import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { TaskGraphs, nodeConditions, conditionValue } from './tasks.js'
import { deliveryKey } from './task-delivery.js'
import { validateTaskNpcRangeAdmission, validateTaskRangeEvent } from './task-condition-events.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import policy from '../configs/task-condition-event-policy.json' with { type: 'json' }

const catalogs = new WeakMap()
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const uint = (value) => Number.isSafeInteger(value) && value >= 0
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
function graphFor(c, taskId) {
    let graphs = catalogs.get(c.tables)
    if (!graphs) catalogs.set(c.tables, (graphs = new TaskGraphs(c.tables)))
    return graphs.get(taskId)
}
function scope(c) {
    const token = c.connectionKey ?? c.combatSessionId
    ensure(
        typeof token === 'string' && token.length > 0,
        'Task NPC range connection is unavailable',
        ErrorCode.InvalidLogic,
    )
    const sceneEpoch = c.state.world.eventEpoch ?? 0
    ensure(uint(sceneEpoch), 'Task NPC range scene scope is invalid', ErrorCode.GameConfig)
    return { version: 1, kind: 'npc-configured-report', session: hash(token), map: c.state.world.map_id, sceneEpoch }
}
function current(c, key) {
    const parts = key.split(':').map(Number)
    ensure(parts.length === 4 && parts.every(uint), 'Invalid pending NPC range key', ErrorCode.GameConfig)
    const [taskId, epoch, nodeId, index] = parts
    if (epoch !== (c.state.taskEpochs?.[taskId] ?? 0)) return null
    const task = c.state.tasks?.find((row) => row.task_id === taskId)
    if (!task || task.client_trace !== true) return null
    const node = task.nodes.find((row) => row.node_id === nodeId)
    if (!node || (c.state.taskEvents?.[key] ?? 0) >= 1) return null
    const graph = graphFor(c, taskId)
    const condition = nodeConditions(graph.nodes.get(nodeId))[index]
    const base = condition?.__type_TaskConditionBaseData
    const data = base?.__type_TaskCondRangeTriggerData
    if (
        condition?.conditionId !== 2519 ||
        condition.contentType !== 16370 ||
        !data ||
        data.listenObject <= 0 ||
        base.mapData?.sceneId !== c.state.world.map_id
    )
        return null
    return { task, graph, node, index, condition, data }
}
function load(c) {
    const next = { ...scope(c), entries: {} },
        old = c.state.taskNpcRangeReports
    if (!old) return next
    ensure(
        object(old) &&
            old.version === 1 &&
            old.kind === 'npc-configured-report' &&
            digest(old.session) &&
            uint(old.map) &&
            uint(old.sceneEpoch) &&
            object(old.entries),
        'Invalid pending NPC range ledger',
        ErrorCode.GameConfig,
    )
    if (old.session !== next.session || old.map !== next.map || old.sceneEpoch !== next.sceneEpoch) return next
    for (const [key, entry] of Object.entries(old.entries)) {
        ensure(object(entry) && digest(entry.definition), 'Invalid pending NPC range definition', ErrorCode.GameConfig)
        if (current(c, key)) next.entries[key] = { definition: entry.definition }
    }
    return next
}
function save(state, ledger) {
    if (Object.keys(ledger.entries).length) state.taskNpcRangeReports = ledger
    else delete state.taskNpcRangeReports
}
function definition(c, ctx) {
    // Called only after the original metadata validator has checked uniqueness
    // and the complete resource chain. No coordinate is runtime NPC evidence.
    const npc = ctx.graph.npcs.find((row) => row.createNpcId === ctx.data.listenObject)
    const template = c.tables.find('worldmap_' + npc.sceneId, npc.npcId)
    const spawner = c.tables.find('world_spawner', template.spawnerId)
    const unit = c.tables.find('unit', spawner.resourceId)
    return hash([
        ctx.condition,
        npc.createNpcId,
        npc.sceneId,
        npc.npcId,
        npc.isAllTask,
        npc.isOverride,
        npc.isAllTask ? null : taskOverrideNodeIds(npc),
        template.cityId,
        template.spawnerId,
        spawner.basicType,
        spawner.objectType,
        spawner.resourceId,
        unit.id,
        unit.model,
        policy.npc_range_enabled,
        policy.npc_range_authority,
    ])
}

// A pre-Before report is received, never condition credit. Hero movement does
// not read this independent typed ledger and cannot supply NPC evidence.
export function deferTaskNpcRangeReport(c, task, graph, node, index, condition) {
    const data = condition.__type_TaskConditionBaseData?.__type_TaskCondRangeTriggerData
    if (!(data?.listenObject > 0) || node.client_before === true) return false
    const key = deliveryKey(c.state, task.task_id, node.node_id, index)
    if ((c.state.taskEvents?.[key] ?? 0) >= 1) return false
    validateTaskNpcRangeAdmission(c, task, data, { graph, node })
    const ledger = load(c)
    ledger.entries[key] = { definition: definition(c, { graph, condition, data }) }
    save(c.state, ledger)
    return true
}

export function reconcileTaskNpcRangeReports(c, taskId, nodeId) {
    if (!c.state.taskNpcRangeReports) return false
    const ledger = load(c)
    let changed = false
    for (const [key, entry] of Object.entries(ledger.entries)) {
        const ctx = current(c, key)
        if (!ctx || ctx.task.task_id !== taskId || ctx.node.node_id !== nodeId || ctx.node.client_before !== true)
            continue
        // Revalidate FINAL authority. Config/capability errors retain their
        // original named errors; unrelated Before does not validate this row.
        validateTaskRangeEvent(c, ctx.task, ctx.data, 0, { graph: ctx.graph, node: ctx.node })
        delete ledger.entries[key]
        if (definition(c, ctx) !== entry.definition) continue
        c.state.taskEvents = { ...c.state.taskEvents, [key]: 1 }
        const task = structuredClone(ctx.task),
            node = task.nodes.find((row) => row.node_id === nodeId)
        node.node_values[ctx.index] = conditionValue(ctx.condition, c.state, { taskId, nodeId, index: ctx.index })
        c.state.tasks = c.state.tasks.map((row) => (row.task_id === taskId ? task : row))
        changed = true
    }
    save(c.state, ledger)
    // The existing Before producer publishes the final authoritative snapshot
    // before its null reply, including the story-owner visibility barrier.
    return changed
}
