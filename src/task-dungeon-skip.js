import policy from '../configs/task-dungeon-skip-policy.json' with { type: 'json' }
import chestPolicy from '../configs/world-chest-progress-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { publishWorldLevelUnlock } from './world-level.js'
import { ensure } from './handlers/common.js'
import { TaskGraphs, acceptTask, asList, taskSnapshot } from './tasks.js'
import { commitTaskCompletion } from './task-completion.js'
import { clearWorkFoodTaskWitnesses } from './task-work-food-witness.js'
import { reconcileDuelAreaProgress } from './kibo-duel-progress.js'
import { grantRewards } from './rewards.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldView, putWorld } from './world-object-draft.js'
import { taskStepRows } from './task-step-rows.js'
import { finishStoryClock } from './world-campaign-clock.js'
import { scaleDungeonChestRewards } from './world-collection-multiplier-settings.js'

const catalogues = new WeakMap(),
    positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function catalogue(tables) {
    let result = catalogues.get(tables)
    if (result) return result
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.enabled &&
            policy.taskRewards === 'unfinished-chain-once-per-epoch' &&
            policy.nodeRewards === 'unambiguous-mandatory-nodes-only' &&
            policy.chests === 'explicit-current-catalogue-unclaimed-only' &&
            policy.treasureGroups === 'task-id-then-chest-ids' &&
            policy.unknownTreasureIds === 'preserve-pending',
        'LOCAL dungeon skip policy is unavailable',
        ErrorCode.GameConfig,
    )
    const mappings = new Map()
    for (const row of tables.get('dungeon_task')) {
        if (row.isSkip !== 1) continue
        const ids = String(row.taskIds).split('|').map(Number)
        ensure(
            ids.length && ids.every(positive) && new Set(ids).size === ids.length && !mappings.has(row.dungeonId),
            'Dungeon skip chain is malformed',
            ErrorCode.GameConfig,
        )
        mappings.set(row.dungeonId, { ...row, ids })
    }
    result = {
        mappings,
        graphs: new TaskGraphs(tables),
        objects: new WorldObjectCatalog(tables),
        chestTypes: new Set(chestPolicy.chestObjectTypes),
    }
    catalogues.set(tables, result)
    return result
}

// A node is mandatory only if removing it disconnects start from end. This
// does not choose a mutually-exclusive branch on the player's behalf.
function mandatoryNodes(graph) {
    const reachesEnd = (blocked) => {
        const queue = [graph.start],
            seen = new Set()
        while (queue.length) {
            const id = queue.pop()
            if (id === blocked || seen.has(id) || !graph.nodes.has(id)) continue
            if (id === graph.end) return true
            seen.add(id)
            queue.push(...asList(graph.nodes.get(id).nextNodeIdList))
        }
        return false
    }
    if (!reachesEnd()) return new Set()
    return new Set([...graph.nodes.keys()].filter((id) => !reachesEnd(id)))
}
function nodeRewards(c, cat, graph, task, pending) {
    const rows = taskStepRows(c.tables, task.task_id).filter((row) => row.reward),
        rewards = [],
        required = rows.length ? mandatoryNodes(graph) : new Set(),
        groups = new Map()
    for (const row of rows) {
        if (!groups.has(row.nodeId)) groups.set(row.nodeId, [])
        groups.get(row.nodeId).push(row)
    }
    for (const [id, steps] of groups) {
        if (task.reward_nodes?.includes(id) || task.finish_nodes.includes(id)) continue
        if (!required.has(id)) {
            pending.push({ kind: 'node-reward-unproven-path', task_id: task.task_id, node_id: id })
            continue
        }
        rewards.push(
            ...grantRewards(
                c.tables,
                c.state,
                steps.flatMap((row) => cat.objects.drops(row.reward, c.randomInt)),
            ),
        )
        ;(task.reward_nodes ??= []).push(id)
    }
    return rewards
}
export function taskDungeonSkipTreasureGroups(tables, dungeonId, taskIds) {
    const tasks = new Set(taskIds),
        groups = []
    for (const entry of tables.get('dungeon_task_skip').filter((row) => row.dungeonId === dungeonId)) {
        ensure(positive(entry.cityId), 'Skip treasure scene is malformed', ErrorCode.GameConfig)
        // Current TDDungeonTaskSkip.get_treasureIds returns List<List<int>>;
        // Lua compositeList also preserves | groups and # fields. Each
        // current group starts with a task in this dungeon's admitted chain.
        for (const text of String(entry.treasureIds ?? '').split('|')) {
            const [taskId, ...ids] = text.split('#').map(Number)
            ensure(
                positive(taskId) && tasks.has(taskId) && ids.length > 0 && ids.every(positive),
                'Skip treasure task group is malformed or outside the dungeon chain',
                ErrorCode.GameConfig,
            )
            groups.push({ cityId: entry.cityId, taskId, ids })
        }
    }
    return groups
}

function chestRewards(c, cat, run, pending, groups) {
    const rewards = [],
        accepted = [],
        visited = new Set()
    for (const entry of groups) {
        ensure(
            c.state.taskRecords?.some((row) => row.task_id === entry.taskId && row.count > 0),
            'Skip treasure group has no completed task in the admitted chain',
            ErrorCode.GameConfig,
        )
        for (const id of entry.ids) {
            const key = `${entry.cityId}:${id}`
            if (visited.has(key)) continue
            visited.add(key)
            const row = cat.objects.find('worldmap_' + entry.cityId, id),
                spawner = row && cat.objects.find('world_spawner', row.spawnerId)
            if (row?.cityId !== entry.cityId || !cat.chestTypes.has(spawner?.objectType)) {
                pending.push({ kind: 'unresolved-treasure', map_id: entry.cityId, object_id: id })
                continue
            }
            const prior = worldView(c.state)?.[key]
            if (prior?.complete || prior?.claims?.complete) continue
            const drops = String(row.statusReward || '')
                    .split('|')
                    .filter(Boolean)
                    .map(Number),
                index = drops.length - 1
            if (!drops.length || !drops.every(positive)) {
                pending.push({ kind: 'treasure-drop-unavailable', map_id: entry.cityId, object_id: id })
                continue
            }
            if (prior?.claims?.[`drop:${index}`]) continue
            rewards.push(
                ...grantRewards(
                    c.tables,
                    c.state,
                    scaleDungeonChestRewards(cat.objects.drops(drops[index], c.randomInt)),
                ),
            )
            putWorld(c.state, key, {
                ...prior,
                obj_id: id,
                complete: true,
                active: false,
                time: c.now,
                state_data: { ...prior?.state_data, complete: true, step: Math.max(1, prior?.state_data?.step ?? 0) },
                last_reward_step: Math.max(1, prior?.last_reward_step ?? 0),
                claims: {
                    ...prior?.claims,
                    [`drop:${index}`]: true,
                    complete: true,
                    dungeon_skip: {
                        dungeon_id: run.dungeon_id,
                        instance_id: run.instance_id,
                        task_id: entry.taskId,
                    },
                },
            })
            accepted.push(key)
        }
    }
    return { rewards, accepted }
}

export function skipTaskDungeon(c, request, { credit, exit }) {
    ensure(positive(request.dungeon_id), 'Invalid skip dungeon identity', ErrorCode.ReqParamsError)
    const cat = catalogue(c.tables),
        mapping = cat.mappings.get(request.dungeon_id)
    ensure(mapping, 'This task dungeon does not allow skipping', ErrorCode.FunctionClosed)
    const run = c.state.storyCampaign
    if (!run) {
        ensure(
            c.state.storyCampaignClears?.[request.dungeon_id]?.skip_receipts &&
                !c.state.entrust?.run &&
                !c.state.multiCampaign &&
                !c.state.cultTrial,
            'No matching active task dungeon',
            ErrorCode.DungeonNotIn,
        )
        return {}
    }
    ensure(
        run.dungeon_id === request.dungeon_id &&
            run.map_id === c.state.world.map_id &&
            run.scenes.includes(c.state.world.map_id) &&
            [2, 3].includes(run.status),
        'Skip request does not match the current task dungeon',
        ErrorCode.NotInDungeonMap,
    )
    ensure(
        Array.isArray(run.task_ids) && JSON.stringify(run.task_ids) === JSON.stringify(mapping.ids),
        'Active skip task chain differs from its configuration',
        ErrorCode.GameConfig,
    )
    if (run.status === 3) return exit(c)
    const groups = taskDungeonSkipTreasureGroups(c.tables, run.dungeon_id, mapping.ids)
    ensure(
        groups.every((entry) => run.scenes.includes(entry.cityId)),
        'Skip treasure scene is outside the current route',
        ErrorCode.GameConfig,
    )
    const rewards = [],
        pending = [],
        completed = [],
        receiptKey = String(run.instance_id)
    ensure(
        Number.isSafeInteger(run.instance_id) && run.instance_id > 0,
        'Skip dungeon instance is unavailable',
        ErrorCode.GameConfig,
    )
    for (const id of mapping.ids) {
        const graph = cat.graphs.get(id)
        let task = c.state.tasks.find((row) => row.task_id === id)
        if (!task && c.state.taskRecords?.some((row) => row.task_id === id && row.count > 0)) continue
        task ??= acceptTask(graph, c.state, c.now)
        rewards.push(...nodeRewards(c, cat, graph, task, pending), ...commitTaskCompletion(c, graph, task))
        clearWorkFoodTaskWitnesses(c.state, id)
        completed.push(id)
    }
    const boxes = chestRewards(c, cat, run, pending, groups)
    publishWorldLevelUnlock(c, completed)
    rewards.push(...boxes.rewards)
    run.completed_scenes = [...run.scenes]
    run.status = 3
    finishStoryClock(c, run)
    credit(c, run.dungeon_id)
    const clear = c.state.storyCampaignClears[run.dungeon_id]
    clear.skip_receipts = {
        ...clear.skip_receipts,
        [receiptKey]: {
            origin: 'LOCAL',
            time: c.now,
            completed_tasks: completed,
            epochs: Object.fromEntries(completed.map((id) => [id, c.state.taskEpochs[id]])),
            claimed_chests: boxes.accepted,
            pending,
            rewards,
        },
    }
    clear.last_completion_source = 'LOCAL-task-skip'
    if (mapping.ids.includes(c.state.pendingTaskStorySync?.task_id)) delete c.state.pendingTaskStorySync
    if (mapping.ids.includes(c.state.pendingTaskScene?.task_id)) delete c.state.pendingTaskScene
    reconcileDuelAreaProgress(c)
    c.pushBefore('CSProtoSyncPlayerData', c.state.player)
    c.pushBefore('CSProtoTaskSync', {
        ...taskSnapshot(c.tables, c.state),
        del_tasks: mapping.ids,
        del_trace_list: mapping.ids,
    })
    if (pending.length)
        console.warn(
            '[task-dungeon-skip]',
            JSON.stringify({
                dungeonId: run.dungeon_id,
                instanceId: run.instance_id,
                action: 'preserve-unresolved-rewards',
                pending,
            }),
        )
    return exit(c)
}
