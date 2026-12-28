import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { deliveryKey } from './task-delivery.js'
import { guidedCultivatedLandRule } from './guided-conditions.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value])
function ruleOf(condition) {
    if (condition?.conditionId !== 2518) return null
    const id = condition.__type_TaskConditionBaseData?.__type_TaskCondGuidedAchievementsData?.achievId,
        rule = guidedCultivatedLandRule(id)
    if (!rule) return null
    const text = JSON.stringify([condition, rule.definition], (_, value) =>
        object(value)
            ? Object.fromEntries(
                  Object.keys(value)
                      .sort()
                      .map((key) => [key, value[key]]),
              )
            : value,
    )
    return { ...rule, fingerprint: createHash('sha256').update(text).digest('hex') }
}
function read(state, context, rule) {
    const root = state.taskCultivationWitnesses
    ensure(root === undefined || object(root), 'Invalid task cultivation source', ErrorCode.GameConfig)
    const value = root?.[deliveryKey(state, context.taskId, context.nodeId, context.index)]
    if (value === undefined) return 0
    ensure(
        object(value) &&
            value.version === 1 &&
            positive(value.value) &&
            value.value <= value.target &&
            positive(value.target) &&
            positive(value.lastGuid) &&
            positive(value.fieldType) &&
            Number.isSafeInteger(value.at) &&
            value.at >= 0 &&
            typeof value.fingerprint === 'string' &&
            /^[a-f0-9]{64}$/.test(value.fingerprint),
        'Malformed task cultivation receipt',
        ErrorCode.GameConfig,
    )
    if (value.fingerprint !== rule.fingerprint) return 0
    ensure(value.target === rule.target, 'Task cultivation target changed', ErrorCode.GameConfig)
    return value.value
}
export function cultivatedLandTaskValue(condition, state, context) {
    const rule = ruleOf(condition)
    if (!rule) return null
    const task = context && state.tasks?.find((row) => row.task_id === context.taskId),
        node = task?.nodes.find((row) => row.node_id === context.nodeId)
    if (!node?.client_before || task.finish_nodes?.includes(context.nodeId)) return 0
    return read(state, context, rule)
}

// LOCAL task-work boundary: credit a newly accepted FieldOpen while this
// node's condition is active, rather than importing already owned farmland.
export function recordTaskCultivation(c, build, getGraphs) {
    const ready = (c.state.tasks ?? []).filter((task) =>
        task.nodes?.some((node) => node.client_before && !task.finish_nodes?.includes(node.node_id)),
    )
    if (!ready.length) return false
    ensure(
        positive(build.guid) &&
            build.status === 1 &&
            build.locate &&
            c.state.home.builds.includes(build) &&
            c.tables.find('home_fieldtype', build.crop_info?.field_type)?.homeBuildingId === build.build_id,
        'Task cultivation source is not a created field',
        ErrorCode.GameConfig,
    )
    const graphs = getGraphs()
    let changed = false
    for (const task of ready) {
        const graph = graphs.get(task.task_id)
        for (const node of task.nodes) {
            if (!node.client_before || task.finish_nodes?.includes(node.node_id)) continue
            const config = graph.nodes.get(node.node_id)
            const conditions = list(
                (config?.__type_TaskConditionNodeData ?? config?.__type_TaskConditonBranchNodeData)?.conditionList,
            )
            conditions.forEach((condition, index) => {
                const rule = ruleOf(condition),
                    scene = condition.__type_TaskConditionBaseData?.mapData?.sceneId
                if (!rule || (scene && scene !== c.state.world.map_id)) return
                const context = { taskId: task.task_id, nodeId: node.node_id, index },
                    current = read(c.state, context, rule)
                if (current >= rule.target) return
                const key = deliveryKey(c.state, task.task_id, node.node_id, index),
                    old = c.state.taskCultivationWitnesses?.[key]
                if (old?.fingerprint === rule.fingerprint && build.guid <= old.lastGuid) return
                c.state.taskCultivationWitnesses = {
                    ...c.state.taskCultivationWitnesses,
                    [key]: {
                        version: 1,
                        fingerprint: rule.fingerprint,
                        target: rule.target,
                        value: current + 1,
                        lastGuid: build.guid,
                        fieldType: build.crop_info.field_type,
                        at: c.now,
                    },
                }
                changed = true
            })
        }
    }
    return changed
}
export function clearTaskCultivationWitnesses(state, taskId, nodeId) {
    const root = state.taskCultivationWitnesses
    if (root === undefined) return false
    ensure(object(root), 'Invalid task cultivation source', ErrorCode.GameConfig)
    const prefix = String(taskId) + ':',
        kept = Object.fromEntries(
            Object.entries(root).filter(
                ([key]) => !key.startsWith(prefix) || (nodeId !== undefined && Number(key.split(':')[2]) !== nodeId),
            ),
        )
    if (Object.keys(kept).length === Object.keys(root).length) return false
    state.taskCultivationWitnesses = kept
    return true
}
