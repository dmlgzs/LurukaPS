import { createHash } from 'node:crypto'
import { asList, nodeConditions } from './tasks.js'
import { taskActions } from './task-scenes.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { liveAttributeEditReason } from './admin-live-edits.js'

// Local administrative policy. These passive condition payloads do not start
// stories, create actors, consume items or enter a dungeon by themselves.
const passiveConditions = new Set([
    '__type_TaskCondLevelData',
    '__type_TaskCondGuidedAchievementsData',
    '__type_TaskCondInSceneData',
    '__type_TaskCondPlayableIsFinishData',
    '__type_TaskCondTimeTriggerData',
    '__type_TaskCondNPCTriggerData',
])
export const liveTaskEditScope = (token) => createHash('sha256').update(token).digest('hex')

export function liveTaskContextReason(gm, state) {
    const common = liveAttributeEditReason(gm, state, '任务')
    if (common) return common
    if (gm.game.tables.find('world_city', state.world.map_id)?.type !== 1) return '首版仅支持单人普通世界中的已接任务'
    const presented = state.world.map_load_finished
    const ready =
        state.world.client_loaded === true ||
        (presented?.map_id === state.world.map_id && Number.isSafeInteger(presented.time))
    if (state.world.scene_transition || !ready) return '场景尚未加载完成，请等待切图结束'
    if (state.pendingTaskStorySync || state.pendingTaskScene || state.pendingCharacterTask)
        return '存在待完成的剧情或场景流程，请先结束该流程'
    if (state.world.pause?.operate || state.worldCampaignClock?.paused_at_ms !== undefined)
        return '请先结束剧情或菜单暂停，回到普通世界'
    if (
        Object.values(state.playableRuns ?? {}).some(
            (run) => run.map_id === state.world.map_id && [1, 2].includes(run.status),
        )
    )
        return '请先结束当前正在执行的玩法'
    const extra = gm.connection(state.player.basic_info.id)?.session.worldExtraStatus
    if (extra?.status) return '请先退出当前临时场景状态'
    return ''
}

function hasGlobalScope(value) {
    if (!value || typeof value !== 'object') return false
    return value.isAllTask === true || Object.values(value).some(hasGlobalScope)
}
export function liveTaskNodeReason(graph, id) {
    const node = graph.nodes.get(id)
    if (!node || node.nodeType !== 30 || !nodeConditions(node).length || !asList(node.nextNodeIdList).length)
        return '首版仅支持有后继的普通条件节点'
    if (taskActions(node).length || taskActions(node, 'after').length) return '该节点包含前后置动作，暂不支持在线重建'
    if (
        graph.controllers.some(
            (controller) => taskOverrideNodeIds(controller).includes(id) || hasGlobalScope(controller),
        )
    )
        return '该节点涉及任务场景控制器，暂不支持在线修改'
    if (graph.transports.some((transport) => asList(transport.__type_TaskNodeTransposData?.taskKeepList).includes(id)))
        return '该节点有专用场景恢复点，暂不支持在线修改'
    for (const condition of nodeConditions(node)) {
        const data = condition.__type_TaskConditionBaseData ?? {}
        const kinds = Object.keys(data).filter((key) => key.startsWith('__type_'))
        if (kinds.length !== 1 || !passiveConditions.has(kinds[0]) || data.mapData?.isClientCreate)
            return '该目标需要专用运行上下文，暂不支持在线修改'
        if (data.__type_TaskCondNPCTriggerData?.storyId > 0) return '该节点绑定剧情，请先完成剧情流程'
        const time = data.__type_TaskCondTimeTriggerData
        if (time && (time.isJumpDay || time.delayTime > 0)) return '该节点包含时间跳转或延时流程，暂不支持在线修改'
    }
    return ''
}

export function liveTaskGuard(state, taskId, token) {
    const guard = state.taskLiveEditGuards?.[taskId]
    return guard?.version === 1 &&
        guard.epoch === (state.taskEpochs?.[taskId] ?? 0) &&
        guard.scope === liveTaskEditScope(token)
        ? guard
        : null
}
export function retiredLiveTaskCallback(c, request) {
    if (
        !c.state.taskLiveEditGuards?.[request.task_id] ||
        !c.combatSessionId ||
        !c.state.tasks?.some((task) => task.task_id === request.task_id)
    )
        return false
    const guard = liveTaskGuard(c.state, request.task_id, c.combatSessionId)
    return !!guard?.retiredNodes.includes(request.node_id)
}
