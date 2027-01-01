import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import policy from '../configs/activity-policy.json' with { type: 'json' }
import { taskPackageEligible } from './task-package-scope.js'
import { TaskGraphs, nodeConditions } from './tasks.js'
import { deliveryKey } from './task-delivery.js'

// These activity buttons read the game constants directly. Their task IDs
// are internal dungeon tasks, not guideTaskId entries in the exterior.
const sources = [
    [160, 'JIYI_PAVILLION_TASK_DUNGEON', 'JIYI_PAVILLION_TASK_GUIDE'],
    [50, 'PARTYGAME_SNOWPARTY_TASK_DUNGEON', 'PARTYGAME_SNOWPARTY_TASK_CHECK'],
]
const cache = new WeakMap()
function verifyEntrance(tables, id, task) {
    const mappings = tables.get('dungeon_task').filter((r) => r.dungeonId === id)
    const dungeon = tables.find('dungeon', id)
    const mapping = mappings[0]
    ensure(
        mappings.length === 1 &&
            mapping.autoExit === 1 &&
            mapping.taskIds === String(task) &&
            tables.find('task', task)?.type === 11 &&
            dungeon &&
            dungeon.doorId === dungeon.groupId,
        'Activity guide task mapping is inconsistent',
        ErrorCode.GameConfig,
    )
    ensure(
        taskPackageEligible(tables.find('task', task)),
        'Activity guide package is unavailable',
        ErrorCode.FunctionClosed,
    )
    const point = tables.find('world_borthpos', Number(mapping.taskTeleportIds))
    const map = point?.cityId
    ensure(
        point?.mainPoint === 1 &&
            tables.find('world_city', map)?.type === 2 &&
            String(tables.find('dungeon_scene', map)?.boolParam).split('|').includes('isTaskDungeon#true'),
        'Activity guide task scene is unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    const [condition, spawner, x, y, count, ...extra] = String(dungeon.victoryCondition).split('#').map(Number)
    ensure(
        condition === 2500 &&
            spawner > 0 &&
            x === 0 &&
            y === 0 &&
            count > 0 &&
            !extra.length &&
            tables.find('world_spawner', spawner)?.objectType === 50 &&
            !tables
                .get('worldmap_' + map)
                .some(
                    (row) =>
                        row.spawnerId === spawner || tables.find('world_spawner', row.spawnerId)?.objectType === 50,
                ),
        'Activity guide has a combat objective',
        ErrorCode.FunctionClosed,
    )
    const graph = new TaskGraphs(tables).get(task)
    const objectives = [...graph.nodes.values()].flatMap((node) =>
        nodeConditions(node).map((condition, index) => ({ node: node.id, index, condition })),
    )
    const [objective] = objectives
    ensure(
        objectives.length === 1 &&
            objective.condition.conditionId === 2519 &&
            objective.condition.__type_TaskConditionBaseData?.__type_TaskCondActiveNPCTriggerData?.npcData?.sceneId ===
                map,
        'Unsupported activity guide task objective',
        ErrorCode.FunctionClosed,
    )
    return { map, node: objective.node, index: objective.index }
}
export function activityTaskDungeon(tables, dungeonId) {
    if (policy.directGuideSettlement !== 'current-task-only') return null
    let bindings = cache.get(tables)
    if (!bindings) {
        bindings = new Map()
        const constants = new Map(tables.get('game').map((row) => [row.title, row.value]))
        for (const [type, dungeonKey, taskKey] of sources) {
            const id = Number(constants.get(dungeonKey))
            if (!id) continue
            const task = Number(constants.get(taskKey))
            const rows = tables
                .get('game_events')
                .filter(
                    (r) =>
                        r.type === type && (type !== 50 || tables.find('game_events_partygame', r.id)?.partytype === 2),
                )
            bindings.set(id, bindings.has(id) || rows.length !== 1 ? null : { activity: rows[0], task })
        }
        cache.set(tables, bindings)
    }
    if (!bindings.has(dungeonId)) return null
    const route = bindings.get(dungeonId)
    ensure(
        route && Number.isSafeInteger(route.task) && route.task > 0,
        'Activity task dungeon binding is unavailable',
        ErrorCode.GameConfig,
    )
    if (!route.map) Object.assign(route, verifyEntrance(tables, dungeonId, route.task))
    return route
}

export function activityGuideFinished(tables, state, run) {
    const guide = activityTaskDungeon(tables, run.dungeon_id)
    if (
        !guide ||
        state.world?.map_id !== guide.map ||
        run.map_id !== guide.map ||
        run.scenes?.length !== 1 ||
        run.scenes[0] !== guide.map ||
        run.task_ids?.length !== 1 ||
        run.task_ids[0] !== guide.task ||
        ![2, 3].includes(run.status) ||
        state.tasks?.some((t) => t.task_id === guide.task)
    )
        return false
    const epoch = state.taskEpochs?.[guide.task]
    const record = state.taskRecords?.find((r) => r.task_id === guide.task)
    return (
        epoch > 0 &&
        state.taskEvents?.[deliveryKey(state, guide.task, guide.node, guide.index)] === 1 &&
        record?.count > 0 &&
        record.time >= run.start_time &&
        Array.isArray(state.taskFinishReceipts?.[`${guide.task}:${epoch}`])
    )
}
