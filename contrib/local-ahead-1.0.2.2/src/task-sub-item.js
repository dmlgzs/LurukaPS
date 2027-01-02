import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const asList = (value) => (value == null ? [] : Array.isArray(value) ? value : [value])

// TaskCondSubItemData is shared by 2501 (itemDatas) and 2515 (submitTaskItem).
// The 1.0.2.2 exporter leaves 2515's scalar item pair unnamed (ProtoMember
// 15402/15403). Evidence: 816012 node 10 creates task item 450055 x1 in its
// before-actions and the condition requires exactly 450055 x1; 818001 node 9
// requires 450021 x1. Named itemDatas always win when the export carries them.
export function subItemRows(data) {
    const rows = asList(data?.itemDatas).filter((row) => row && typeof row === 'object')
    if (rows.length) return rows
    const itemId = data?.__field_15402,
        count = data?.__field_15403
    return Number.isInteger(itemId) && itemId > 0 && Number.isInteger(count) && count > 0 ? [{ itemId, count }] : []
}

// Pure requirement parse. 2515's shipped rows use the task-item category
// (task_item table); itemBigType is absent (0) there and explicitly 20 on the
// 2501 task-item rows. Other categories are not evidenced and stay closed.
export function subItemRequirements(condition) {
    const data = condition.__type_TaskConditionBaseData?.__type_TaskCondSubItemData
    ensure(data, 'Not a task sub-item condition', ErrorCode.GameConfig)
    const rows = subItemRows(data)
    ensure(rows.length > 0, 'Empty task sub-item requirement', ErrorCode.GameConfig)
    const itemBigType = data.itemBigType || 20
    ensure(itemBigType === 20, 'Unsupported task sub-item category', ErrorCode.FunctionClosed)
    const requirements = new Map()
    for (const row of rows) {
        ensure(
            Number.isInteger(row.itemId) && row.itemId > 0 && Number.isInteger(row.count) && row.count > 0,
            'Invalid task sub-item requirement',
            ErrorCode.GameConfig,
        )
        const key = `${itemBigType}:${row.itemId}`
        requirements.set(key, (requirements.get(key) ?? 0) + row.count)
    }
    return { data, requirements, itemBigType }
}

// Delivery receipts use the same epoch key as task-delivery.deliveryKey.
export function subItemDeliveryDone(state, spec, context) {
    if (!context) return false
    const key = `${context.taskId}:${state.taskEpochs?.[context.taskId] ?? 0}:${context.nodeId}:${context.index}`,
        record = state.taskDeliveries?.[key] ?? {}
    return [...spec.requirements].every(([id, count]) => (record[id] ?? 0) >= count)
}

// The interaction target must be the configured NPC in the current scene.
// A client-created NPC (npcType NowCreateNpc) is instantiated by the task
// entity itself, so its template may legitimately be absent from worldmap_*;
// a static NPC must exist in the authoritative scene table.
export function validateSubItemTarget(tables, state, condition) {
    const base = condition.__type_TaskConditionBaseData,
        data = base?.__type_TaskCondSubItemData
    ensure(data, 'Not a task sub-item condition', ErrorCode.GameConfig)
    const npc = data.createNpcData,
        scene = data.mapId || npc?.sceneId || base?.mapData?.sceneId
    ensure(Number.isInteger(scene) && scene > 0, 'Task sub-item scene is unavailable', ErrorCode.GameConfig)
    ensure(state.world?.map_id === scene, 'Task submission is in a different map')
    if (npc?.createNpcId) {
        ensure(
            npc.sceneId === scene && Number.isSafeInteger(npc.createNpcId) && npc.createNpcId > 0 && npc.npcId >= 0,
            'Task sub-item NPC is malformed',
            ErrorCode.GameConfig,
        )
        if (npc.npcId) {
            const template = tables.find(`worldmap_${scene}`, npc.npcId)
            if (template) ensure(template.cityId === scene, 'Task sub-item NPC template is in another scene')
        }
        return
    }
    ensure(Number.isSafeInteger(data.npcId) && data.npcId > 0, 'Task sub-item NPC is unavailable', ErrorCode.GameConfig)
    ensure(tables.find(`worldmap_${scene}`, data.npcId), 'Task sub-item NPC is not in the scene', ErrorCode.GameConfig)
}
