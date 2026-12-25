import { ErrorCode } from './error-codes.js'
import { worldView, putWorld } from './world-object-draft.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { taskActionData } from './task-action-data.js'
import { WorldObjectCatalog } from './world-objects.js'

const list = (value) => (value == null ? [] : [value].flat())
const receiptKey = (state, taskId, nodeId, phase, index) =>
    `${taskId}:${state.taskEpochs?.[taskId] ?? 0}:${nodeId}:${phase}:${index}`

function organActions(config, phase) {
    const data = config?.__type_TaskConditionNodeData ?? config
    return list(data?.[phase === 'before' ? 'beforActionList' : 'afterActionList']).flatMap((action, index) => {
        if (action.contentType !== 3100) return []
        const change = taskActionData(action).__type_TaskWorldUnitStaetChangeData
        ensure(change, 'Task world state action payload is missing', ErrorCode.GameConfig)
        // Current WorldMapObjType.OrganObj=1. RepairObj=2 has a separate
        // repair/visual/claim lifecycle and is not implemented by this action.
        if (change.worldMapObjType !== 1) return []
        ensure(
            Number.isSafeInteger(change.sceneId) &&
                change.sceneId > 0 &&
                Number.isSafeInteger(change.worldMapId) &&
                change.worldMapId > 0 &&
                [0, 1].includes(change.worldMapObjStateType),
            'Invalid task organ state action',
            ErrorCode.GameConfig,
        )
        return [{ index, change }]
    })
}

export function pendingTaskOrganReset(state, taskId, nodeId, config, condition) {
    const target = condition.__type_TaskConditionBaseData?.__type_TaskCondEntityStatusData
    if (condition.conditionId !== 2521 || target?.status !== 1) return false
    return organActions(config, 'before').some(
        ({ index, change }) =>
            change.worldMapObjStateType === 0 &&
            change.sceneId === target.sceneId &&
            change.worldMapId === target.npcId &&
            !readDraftField(state, 'taskWorldStateActionReceipts')?.[
                receiptKey(state, taskId, nodeId, 'before', index)
            ],
    )
}

export function applyTaskOrganStateActions(tables, state, taskId, nodeId, config, phase) {
    const catalog = new WorldObjectCatalog(tables),
        changed = []
    for (const { index, change } of organActions(config, phase)) {
        const key = receiptKey(state, taskId, nodeId, phase, index)
        if (state.taskWorldStateActionReceipts?.[key]) continue
        const { row, spawner, pos } = catalog.object(change.sceneId, change.worldMapId)
        ensure(spawner.objectType === 13, 'Task organ action targets another object type', ErrorCode.GameConfig)
        const objectKey = `${change.sceneId}:${change.worldMapId}`,
            old = worldView(state)?.[objectKey],
            complete = change.worldMapObjStateType === 1
        const record = {
            ...old,
            obj_id: row.id,
            active: old?.active ?? true,
            pos,
            complete,
            state_data: { ...old?.state_data, step: complete ? 1 : 0, complete },
        }
        // Reset this task's reusable organ, not its previously paid rewards.
        putWorld(state, objectKey, record)
        ;(state.taskWorldStateActionReceipts ??= {})[key] = {
            map_id: change.sceneId,
            obj_id: row.id,
            complete,
        }
        const { claims, ...obj } = record
        changed.push({ map_id: change.sceneId, obj })
    }
    return changed
}
