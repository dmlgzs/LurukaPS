import { recordMassKiboRetirement } from './mass-kibo.js'
import { TaskGraphs, asList, nodeConditions } from './tasks.js'
import { recordActiveProgress } from './daily-active.js'
import { guidedKillRule } from './guided-conditions.js'
import { deliveryKey } from './task-delivery.js'
import { WorldObjectCatalog } from './world-objects.js'
import { taskEnemyGroups } from './task-enemy-groups.js'
import { recordExplorationKill } from './kill-exploration.js'
import { recordWorldBossKill } from './world-boss-kill-progress.js'
import { recordWorldBossDeathFact } from './world-boss-death-facts.js'
import { recordLimitedBossDefeat } from './world-boss-daily.js'
import { recordWorldBossRespawn } from './world-boss-respawn-state.js'
import { recordWorldEnemyRetirement } from './world-enemy-respawn-state.js'
import { recordWeeklyRareRetirement } from './world-weekly-rare-kibo.js'
import { mutableTaskEvents } from './task-event-state.js'
import { readDraftField } from './query-draft.js'
const catalogs = new WeakMap()
function catalog(tables) {
    let value = catalogs.get(tables)
    if (!value)
        catalogs.set(tables, (value = { graphs: new TaskGraphs(tables), world: new WorldObjectCatalog(tables) }))
    return value
}
export function guidedKillMatchesTarget(tables, state, entity, rule, world) {
    if (entity.captured) return false
    const pack = tables.find('enemy_pack', entity.pack_id),
        enemy = tables.find('enemy', entity.config_id)
    if (!enemy || pack?.specialCreateType === 1 || pack?.ECampType === 2) return false
    const sceneType = tables.find('world_city', state.world.map_id)?.type
    if ([1, 2].includes(rule.sceneType) && rule.sceneType !== sceneType) return false
    if (rule.monsterId && rule.monsterId !== enemy.id) return false
    if (rule.monsterType && rule.monsterType !== enemy.enemyType) return false
    if (rule.groupId) {
        const runtime = state.worldObjects?.[state.world.map_id + ':' + entity.object_id]
        let groupId = runtime?.expand_data?.battle_group?.monsters?.find((m) => m.uid === entity.uuid)?.obj_key
            ?.group_id
        if (!groupId) groupId = taskEnemyGroups(tables, state).find((g) => g.objectId === entity.object_id)?.groupId
        if (!groupId) {
            try {
                groupId = world.find('worldmap_' + state.world.map_id, entity.object_id)?.expandId
            } catch (e) {
                if (e.code !== 'ENOENT') throw e
            }
        }
        if (groupId !== rule.groupId) return false
    }
    return true
}
function matches(tables, state, entity, rule, world) {
    return entity.hp === 0 && entity.alive_state === 1 && guidedKillMatchesTarget(tables, state, entity, rule, world)
}
function eachKillGoal(tables, state, fn, current) {
    const { graphs, world } = catalog(tables)
    for (const task of current ? [current.task] : (readDraftField(state, 'tasks') ?? [])) {
        const graph = graphs.get(task.task_id)
        for (const node of current ? [current.node] : (task.nodes ?? [])) {
            if (!node.client_before) continue
            const config = graph.nodes.get(node.node_id)
            nodeConditions(config).forEach((q, index) => {
                if (q.conditionId !== 2518) return
                const base = q.__type_TaskConditionBaseData,
                    rule = guidedKillRule(base?.__type_TaskCondGuidedAchievementsData?.achievId)
                if (!rule || (base.mapData?.sceneId && base.mapData.sceneId !== state.world.map_id)) return
                if (!base.mapData?.sceneId && rule.sceneType === 2) {
                    const run = readDraftField(state, 'storyCampaign')
                    if (
                        run?.status !== 2 ||
                        run.map_id !== state.world.map_id ||
                        run.dungeon_id !== graph.dungeonId ||
                        !run.task_ids?.includes(task.task_id)
                    )
                        return
                }
                fn({
                    task,
                    node,
                    config,
                    graph,
                    base,
                    rule,
                    index,
                    world,
                    key: deliveryKey(state, task.task_id, node.node_id, index),
                })
            })
        }
    }
}
// Called once on the authoritative alive->dead transition, never on repeated
// reports against an already dead enemy. Counts are scoped to the active node.
export function recordGuidedKill(tables, state, entity, now, worldFinishes) {
    let activityChanged = false
    if (now !== undefined) {
        recordExplorationKill(tables, state, entity, now)
        recordWorldBossKill(tables, state, entity)
        const fact = recordWorldBossDeathFact(tables, state, entity, now)
        recordLimitedBossDefeat(tables, state, fact)
        recordWorldBossRespawn(tables, state, fact)
        activityChanged = recordActiveProgress(tables, state, 12002, 1, now)
        if ([1, 2].includes(tables.find('enemy', entity.config_id)?.enemyType))
            activityChanged = recordActiveProgress(tables, state, 15014, 1, now) || activityChanged
    }
    eachKillGoal(tables, state, ({ rule, key, world }) => {
        if (!matches(tables, state, entity, rule, world)) return
        const previous = readDraftField(state, 'taskEvents')?.[key] ?? 0,
            next = Math.min(rule.count, previous + 1)
        if (next !== previous) mutableTaskEvents(state)[key] = next
    })
    if (now !== undefined) {
        recordWorldEnemyRetirement(tables, state, entity, now, worldFinishes)
        recordWeeklyRareRetirement(tables, state, entity, now, worldFinishes)
        recordMassKiboRetirement(tables, state, entity, now, worldFinishes)
    }
    return activityChanged
}
// Scene-zero goals can point at the condition row itself. In that case
// require a matching spawn slot in this dungeon, not just the enemy species.
function initialTarget(tables, run, world, base, entity) {
    const target = base.mapData.targetId
    if (base.mapData.sceneId || target !== base.__type_TaskCondGuidedAchievementsData.achievId)
        return entity.object_id === target
    if (!Number.isSafeInteger(entity.slot) || entity.slot < 0 || entity.slot >= 24) return false
    const object = world.find('worldmap_' + run.map_id, entity.object_id)
    if (!object || tables.find('world_spawner', object.spawnerId)?.objectType !== 50) return false
    const group = tables.find('world_enemy_group', object.expandId)
    const pack = Number(group?.enemyList?.split('|')[entity.slot])
    return (
        pack > 0 &&
        pack === entity.pack_id &&
        tables.find('enemy_pack', pack)?.enemyId === entity.config_id &&
        entity.uuid === ((3n << 56n) | (BigInt(entity.slot) << 32n) | BigInt(object.id)).toString()
    )
}

// The first enemy can die before the Before receipt arrives. Reconcile the
// checkpoint only, never replay death effects or credit a later objective.
export function recoverInitialDungeonKills(tables, state, current) {
    const run = readDraftField(state, 'storyCampaign')
    if (run?.status !== 2 || run.map_id !== state.world.map_id || state.combat?.map_id !== run.map_id) return
    eachKillGoal(
        tables,
        state,
        ({ task, node, config, graph, base, rule, key, world, index }) => {
            if (!run.task_ids?.includes(task.task_id) || !base.mapData?.targetId) return
            const previous = readDraftField(state, 'taskEvents')?.[key] ?? 0
            if (previous >= rule.count) return
            const parents = asList(config.prevNodeIdList)
            if (!parents.length || !parents.every((id) => graph.nodes.get(id)?.nodeType === 10)) return
            const since = Math.max(run.start_time, task.start_time ?? 0)
            let count = 0
            for (const entity of Object.values(readDraftField(state.combat, 'entities') ?? {})) {
                if (
                    !(entity.updated_at >= since) ||
                    !matches(tables, state, entity, rule, world) ||
                    !initialTarget(tables, run, world, base, entity)
                )
                    continue
                if (++count >= rule.count) break
            }
            if (count <= previous) return
            mutableTaskEvents(state)[key] = count
            // Login runs refreshTaskProgress on its borrowed rows afterwards.
            // Before owns a writable node and must send its value before the ACK.
            if (current) node.node_values[index] = count
        },
        current,
    )
}
