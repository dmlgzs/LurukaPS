import { markAchievementSource, readDraftField } from './dirty-rows.js'
import { clearTaskRangeSignals } from './task-range-signal-state.js'
import { clearMapObjects, editWorld, putWorld, worldView } from './world-object-draft.js'
import { currentTaskChainFinished } from './task-chain-completion.js'
import { storyCampaignStorySatisfied } from './story-campaign-story-receipts.js'
import { storyWaveElapsed } from './story-wave-timeout.js'
import { localPlayableCampaignRoute, localCampaignSatisfied } from './campaign-playable-route.js'
import { combatEntityView, indexCombatGroupMembers } from './combat-enemy-lifecycle.js'
import { activateSceneCombatGroup } from './scene-combat-group-lifecycle.js'
import { campaignSceneGroupPhase } from './campaign-scene-group-policy.js'
import { currentCampaignStageRoute } from './current-campaign-stage-route.js'
import { clearCampaignPlayables } from './campaign-playable-ledger.js'
import { teachingConfig } from './teaching.js'
import { teachingSceneVictory, teachingSceneExit } from './teaching-scene-victory.js'
import { ErrorCode } from './error-codes.js'
import { visibleEnemySlots } from './enemy-group-visibility.js'
import { tableWaveCampaignRoute, storyCampaignStagePlan } from './table-wave-campaign.js'
import { ensure } from './handlers/common.js'
import fs from 'node:fs'
import { campaignStagePlan, campaignStageSatisfied, campaignFriendlyGroupAvailable } from './campaign-stage-plan.js'
import { combatState } from './combat-state.js'
import { enemyDefinition } from './enemy-state.js'
import { inactiveCampaignEnemyGroup } from './inactive-campaign-enemies.js'
import { TaskGraphs, nodeConditions, makeNode } from './tasks.js'
import { taskActions } from './task-scenes.js'

export function campaignEntryTasks(tables, state, dungeonId) {
    const graphs = new TaskGraphs(tables)
    return (state.tasks ?? []).filter((task) =>
        task.nodes.some((node) =>
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).some(
                (condition) =>
                    condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData?.dungeonId === dungeonId,
            ),
        ),
    )
}

export function storyCampaignReturnWorld(tables, state, run) {
    const saved = run.return_world
    if (saved && tables.find('world_city', saved.map_id) && !run.scenes.includes(saved.map_id)) return saved
    const graphs = new TaskGraphs(tables)
    const points = (run.entry_tasks ?? campaignEntryTasks(tables, state, run.dungeon_id)).flatMap((task) =>
        task.nodes.flatMap((node) =>
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).flatMap((condition) => {
                const base = condition.__type_TaskConditionBaseData
                if (base?.__type_TaskCondDungeonData?.dungeonId !== run.dungeon_id) return []
                const point = tables.find('world_borthpos', base.mapData?.birthId)
                return point && point.cityId === base.mapData?.sceneId && !run.scenes.includes(point.cityId)
                    ? [point]
                    : []
            }),
        ),
    )
    const previous = [...(state.worldHistory ?? [])]
        .reverse()
        .find((world) => points.some((point) => point.cityId === world.map_id))
    if (previous) return previous
    ensure(points.length > 0, 'Story dungeon return entrance unavailable', ErrorCode.NotFoundBirthPoint)
    // An internal return map is a legacy bad snapshot. Recover the actual
    // entrance from the active parent condition, never from a dungeon checkpoint.
    return tables.position(points[0])
}

export function traceStoryCampaignTask(state) {
    const run = state.storyCampaign
    if (run?.status !== 2 || run.map_id !== state.world.map_id) return null
    const task = state.tasks.find((task) => run.task_ids?.includes(task.task_id))
    if (task) task.client_trace = true
    return task ?? null
}

// Only an admitted scene change starts a new loading handshake. Both 9506
// and task transfers keep the same campaign and its completed-scene ledger.
export function switchStoryScene(run, mapId) {
    run.map_id = mapId
    run.stage_index = 0
    delete run.initialized_scene
    delete run.loading_complete_at
    delete run.task_context_loaded_map
    delete run.pending_task_transfer
}

// EnterWorldMap has already validated the active task/node's configured
// transfer point. End-node transfers arrive before TaskFinish in CBT3.
export function preserveCampaignTaskTransfer(tables, state, request, point, { recovery = false } = {}) {
    const run = state.storyCampaign
    if (!run?.task_ids?.includes(request.task_id) || !point) return false
    if (!run.scenes.includes(point.cityId)) {
        // Old runs only stored checkpoint maps. A validated task transfer can
        // enter an intermediate scene that has no taskTeleportIds entry.
        const scenes = storyCampaignConfig(tables, run.group_id, run.difficulty).scenes.map(({ scene }) => scene.id)
        if (!scenes.includes(point.cityId)) return false
        run.scenes = scenes
    }
    ensure(run.status === 2, 'Story dungeon is not active', ErrorCode.EntrustMapInvalid)
    if (run.map_id !== point.cityId) {
        // A source-validated recovery changes position, not scene-clear facts.
        if (!recovery && !run.completed_scenes.includes(run.map_id)) run.completed_scenes.push(run.map_id)
        switchStoryScene(run, point.cityId)
    }
    run.pending_task_transfer = {
        task_id: request.task_id,
        node_id: request.node_id,
        point_id: point.id,
        map_id: point.cityId,
    }
    return true
}

// Called only when leaving a campaign, never on battle/movement reports.
export function resetCampaignTasks(tables, state, run) {
    clearCampaignPlayables(state, run)
    if (!run.task_ids?.length) return null
    const aborted = run.status !== 3
    const graphs = new TaskGraphs(tables)
    const restored = []
    for (const id of run.task_ids) clearTaskRangeSignals(state, id)
    state.tasks = state.tasks.filter((task) => !run.task_ids.includes(task.task_id))
    if (aborted) {
        markAchievementSource(state, 'completed-task')
        state.taskRecords = (state.taskRecords ?? []).filter((task) => !run.task_ids.includes(task.task_id))
        // Old active saves lack entry snapshots. Their still-active dungeon
        // condition is enough to rebuild its client actions without rewinding
        // unrelated story nodes or fabricating a prior task position.
        for (const saved of run.entry_tasks ?? campaignEntryTasks(tables, state, run.dungeon_id)) {
            const current = state.tasks.find((task) => task.task_id === saved.task_id)
            if (!current) continue
            clearTaskRangeSignals(state, saved.task_id)
            const task = structuredClone(saved)
            task.reward_nodes = [...new Set([...(saved.reward_nodes ?? []), ...(current.reward_nodes ?? [])])]
            task.nodes = task.nodes.map((node) => ({
                ...node,
                ...makeNode(graphs.get(task.task_id), node.node_id, state),
            }))
            state.tasks[state.tasks.indexOf(current)] = task
            restored.push(task.task_id)
            for (const node of task.nodes)
                delete state.taskSceneReceipts?.[
                    `${task.task_id}:${state.taskEpochs?.[task.task_id] ?? 0}:${node.node_id}`
                ]
        }
    }
    if (
        run.task_ids.includes(state.pendingTaskStorySync?.task_id) ||
        restored.includes(state.pendingTaskStorySync?.task_id)
    )
        delete state.pendingTaskStorySync
    if (run.task_ids.includes(state.pendingTaskScene?.task_id) || restored.includes(state.pendingTaskScene?.task_id))
        delete state.pendingTaskScene
    const playableIds = new Set(
        run.task_ids.flatMap((id) =>
            [...graphs.get(id).nodes.values()].flatMap((node) =>
                nodeConditions(node)
                    .map(
                        (condition) =>
                            condition.__type_TaskConditionBaseData?.__type_TaskCondPlayableIsFinishData?.playableID,
                    )
                    .filter(Boolean),
            ),
        ),
    )
    for (const id of playableIds) {
        delete state.playableRuns?.[id]
        if (aborted) delete state.playableFinishes?.[id]
    }
    for (const key of Object.keys(state.playableEnemies ?? {})) {
        const [map, , play] = key.split(':').map(Number)
        if (run.scenes.includes(map) && playableIds.has(play)) delete state.playableEnemies[key]
    }
    return {
        // Deleting the parent clears TaskManager's consumed auto-entry PlayerPrefs.
        // Update its reset node in place so returning to the overworld does not
        // trigger gotoDungeon again. Internal tasks are still fully removed.
        del_tasks: [...run.task_ids],
        del_task_records: aborted ? run.task_ids : [],
        del_trace_list: run.task_ids,
    }
}

// Older story dungeons lack dungeon_task foreign keys. Keep the locally
// evidenced routes in data and validate their opening stories and final target.
const legacyRoutes = new Map(
    JSON.parse(fs.readFileSync(new URL('../configs/story-campaign-scenes.json', import.meta.url))).map((row) => [
        row.dungeon_id,
        row,
    ]),
)

// Dungeon type 1 also covers commissions, crises and cultivation. Only
// task routes and the explicit legacy story route use untimed story clears.
export function storyInstanceDungeons(tables) {
    const ids = new Set(tables.get('dungeon_task').map((row) => row.dungeonId))
    for (const route of legacyRoutes.values()) if (route.mode === 'legacy') ids.add(route.dungeon_id)
    return ids
}

// A task's map trigger may identify the entrance even when the dungeon
// declares no stage teleports. Never promote it to a transfer permission.
function taskSceneEntrance(tables, dungeon, graph) {
    if (
        graph.dungeonId !== dungeon.id ||
        graph.config.type !== 11 ||
        dungeon.victoryCondition !== `2007#${graph.config.id}`
    )
        return
    let entrance
    for (const node of graph.nodes.values()) {
        for (const condition of nodeConditions(node)) {
            const map = condition.__type_TaskConditionBaseData?.mapData
            if (!map?.birthId) continue
            if (entrance && entrance.id !== map.birthId) return
            const point = entrance ?? tables.find('world_borthpos', map.birthId)
            if (point?.mainPoint !== 1 || point.cityId !== map.sceneId) return
            entrance = point
        }
    }
    if (
        entrance &&
        String(tables.find('dungeon_scene', entrance.cityId)?.boolParam).split('|').includes('isTaskDungeon#true')
    )
        return entrance
}

export function storyCampaignConfig(tables, groupId, difficulty) {
    const matches = tables
        .get('dungeon')
        .filter((row) => row.groupId === groupId && row.dungeonGroupOrder === difficulty)
    ensure(matches.length === 1, 'Unknown campaign difficulty')
    const dungeon = matches[0]
    if (tables.get('train_task').some((row) => row.dungeonId === dungeon.id && [1, 2].includes(row.groupType)))
        return teachingConfig(tables, dungeon)
    const taskMapping = tables.get('dungeon_task').find((row) => row.dungeonId === dungeon.id)
    const taskIds = taskMapping ? String(taskMapping.taskIds).split('|').map(Number) : []
    const graphs = taskMapping ? new TaskGraphs(tables) : null
    const noTeleports = taskMapping?.taskTeleportIds === ''
    const taskPoints =
        taskMapping && !noTeleports
            ? String(taskMapping.taskTeleportIds)
                  .split('|')
                  .map((id) => tables.find('world_borthpos', Number(id)))
            : []
    const entryPoints =
        noTeleports && taskIds.length === 1 ? [taskSceneEntrance(tables, dungeon, graphs.get(taskIds[0]))] : taskPoints
    ensure(
        !taskMapping || (taskIds.length === entryPoints.length && entryPoints.every(Boolean)),
        'Campaign task scene mapping unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    const savedRoute = legacyRoutes.get(dungeon.id)
    const currentStageRoute = taskMapping ? null : currentCampaignStageRoute(tables, dungeon)
    const route = taskMapping
        ? null
        : (currentStageRoute ??
          (savedRoute?.mode === 'table_waves' || !savedRoute
              ? (tableWaveCampaignRoute(tables, dungeon) ?? localPlayableCampaignRoute(tables, dungeon))
              : savedRoute))
    ensure(taskMapping || route, 'Campaign group is not implemented', ErrorCode.InvalidProtoID)
    const transferPoints = taskIds.flatMap((id) =>
        [...graphs.get(id).nodes.values()].flatMap((node) =>
            [...taskActions(node), ...taskActions(node, 'after')]
                .map((action) => action.__type_TaskTransferBaseData?.transferPointId)
                .filter(Boolean)
                .map((id) => tables.find('world_borthpos', id)),
        ),
    )
    ensure(transferPoints.every(Boolean), 'Campaign task transfer point unavailable', ErrorCode.NotFoundBirthPoint)
    const scenePoints = [...entryPoints, ...transferPoints]
    const sceneIds = taskMapping ? [...new Set(scenePoints.map((point) => point.cityId))] : route.scene_ids
    const scenes = sceneIds.map((id) => {
        const city = tables.find('world_city', id),
            scene = tables.find('dungeon_scene', id)
        const point = taskMapping
            ? scenePoints.find((point) => point.cityId === id)
            : tables.get('world_borthpos').find((row) => row.cityId === id && row.mainPoint === 1)
        ensure(
            city?.type === 2 && scene?.mapId === id && point,
            'Campaign scene unavailable',
            ErrorCode.InstanceSceneConfNotExist,
        )
        return { city, scene, point }
    })
    if (!taskMapping && !['table_waves', 'local_playable', 'current_declared_stages'].includes(route.mode)) {
        ensure(
            scenes.length === route.opening_stories.length &&
                scenes.every(({ scene }, i) =>
                    scene.intParam.split('|').includes('story_id_0#' + route.opening_stories[i]),
                ),
            'Campaign story scene mapping changed',
            ErrorCode.GameConfig,
        )
        if (route.mode === 'stage_conditions') {
            scenes.forEach(({ scene }) => campaignStagePlan(tables, scene.id))
            const parts = String(dungeon.victoryCondition).split('#').map(Number),
                [kind, spawner, , target, count] = parts,
                plan = scenes.flatMap(({ scene }) => campaignStagePlan(tables, scene.id)),
                last = plan.at(-1)
            if (route.victory_group_condition) {
                // Explicit compatibility adapter for a legacy group-count condition.
                // Require exact config plus all table stages; do not accept a client win alone.
                ensure(
                    JSON.stringify(parts) === JSON.stringify(route.victory_group_condition) &&
                        kind === 2905 &&
                        parts.length === 3 &&
                        parts[2] > 0 &&
                        plan.flat().filter((row) => row.expandId === parts[1]).length === parts[2] &&
                        last.every((row) => row.expandId === parts[1]),
                    'Campaign victory group mapping changed',
                    ErrorCode.GameConfig,
                )
            } else
                ensure(
                    kind === 2500 &&
                        target > 0 &&
                        count === last.length &&
                        last.some((row) => row.id === target && row.spawnerId === spawner),
                    'Campaign final target mapping changed',
                    ErrorCode.GameConfig,
                )
        } else
            ensure(
                dungeon.victoryCondition === scenes[0].scene.victoryCondition,
                'Campaign story condition changed',
                ErrorCode.GameConfig,
            )
    }
    return {
        dungeon,
        scenes,
        taskMapping,
        taskIds,
        taskPoints,
        stageConditions: ['stage_conditions', 'table_waves', 'local_playable', 'current_declared_stages'].includes(
            route?.mode,
        ),
        localPlayableRoute: route?.mode === 'local_playable' ? route : null,
        victoryStageCount: route?.victory_stage_count,
    }
}

export function storyCampaignSnapshot(state, nowMs) {
    const run = state.storyCampaign
    // A single task can win the dungeon without completing the scene's
    // independent enemy objective. Keep route receipts internal in that case.
    const taskVictory =
        run.status === 3 &&
        run.scenes?.length === 1 &&
        run.task_ids?.length === 1 &&
        readDraftField(state, 'storyCampaignClears')?.[run.dungeon_id]?.task_proof?.victory_task_id === run.task_ids[0]
    return {
        // Client levelPolicy=3 uses this field as a dungeon table key, not a
        // unique run number. A generated instance ID makes every slot level 0.
        dungeon_id: run.dungeon_id,
        dungeon_instance_id: run.dungeon_id,
        cur_scene_id: run.map_id,
        status: run.status,
        start_time: run.start_time,
        // The 10082 dungeon_task capture has no separate battle-start epoch.
        real_start_time: run.wave_start_ms
            ? Math.floor(run.wave_start_ms / 1000)
            : run.task_ids?.length || run.wave_limit_seconds
              ? 0
              : run.start_time,
        ...(run.wave_start_ms ? { total_elapse_time: storyWaveElapsed(state, run, nowMs) } : {}),
        end_time: run.clock_end_time ?? run.end_time ?? 0,
        // Current dungeon_task routes have no challenge list. Their story
        // clear is a status transition, not a one-star challenge reward.
        star: run.status === 3 && !run.task_ids?.length ? 1 : 0,
        // ServerDungeonSceneData.Refresh reads the ordered route, status and
        // step from 9505. Object state is synchronized separately by 9103.
        scene_datas: [...new Set(run.scenes ?? [...run.completed_scenes, run.map_id])].map((id) => ({
            scene_id: id,
            scene_status: !taskVictory && run.completed_scenes.includes(id) ? 1 : 0,
            ...(taskVictory ? { win_values: [0] } : {}),
            cur_step: id === run.map_id ? (run.stage_index ?? 0) : 0,
            objs: [],
        })),
    }
}

export function storyCampaignMapUpdate(run, creator_id) {
    const { map_id } = run
    const objs = run.scene_objects.map((row) => {
        if (!Object.hasOwn(row, 'claims')) return row
        const { claims, ...object } = row
        return object
    })
    return { cmd: 47, creator_id, map_id, map_info: { creator_id, map_id, objs } }
}

export function ensureStoryCampaignScene(tables, state, now, activationMs = now * 1000) {
    const run = state.storyCampaign
    if (!run || state.world.map_id !== run.map_id) return false
    if (worldView(state) == null) state.worldObjects = {}
    const rows = tables.get(`worldmap_${run.map_id}`),
        sceneTime =
            Number.isSafeInteger(run.start_time) && run.start_time > 0 && run.start_time <= 0xffffffff
                ? run.start_time
                : null
    let changed = false
    if (run.initialized_scene !== run.map_id) {
        clearMapObjects(state, run.map_id)
        delete state.combat
        run.initialized_scene = run.map_id
        changed = true
    }
    const battle = combatState(state, now)
    let groupMembers
    const scene = tables.find('dungeon_scene', run.map_id)
    const exit = run.teaching_id ? teachingSceneExit(tables, scene) : null
    const spawnerId = Number(String(scene?.victoryCondition).split('#')[1])
    const waves = rows.filter((row) => row.spawnerId === spawnerId).sort((a, b) => a.id - b.id)
    for (const row of rows) {
        const key = `${run.map_id}:${row.id}`
        let record = editWorld(state, key)
        if (!record) {
            const pos = String(row.position)
                .split('|')
                .map((n) => Math.round(Number(n) * 100))
            ensure(
                pos.length === 3 && pos.every(Number.isFinite),
                'Campaign object position missing',
                ErrorCode.GameConfig,
            )
            record = putWorld(state, key, {
                obj_id: row.id,
                active: run.task_ids?.length || run.stage_conditions ? row.initStatus !== 1 : true,
                complete: false,
                pos: { x: pos[0], y: pos[1], z: pos[2] },
                state_data: { step: 0, complete: false },
            })
            changed = true
        }
        if (row.id === exit?.id && row.initStatus === 1) {
            const opened = run.completed_scenes.includes(run.map_id)
            if (record.active !== opened) {
                record.active = opened
                changed = true
            }
        }
        const spawner = tables.find('world_spawner', row.spawnerId)
        // Current ServerMap adds10 to next_time. Restore persistent hidden
        // props and dormant task groups before the inactive-group early return,
        // without replacing any explicit timer or inventing an old run's date.
        if (
            sceneTime !== null &&
            record.active === false &&
            spawner &&
            spawner.objectType !== 51 &&
            (spawner.objectType === 50 || !String(spawner.spawnerReborn ?? '').trim()) &&
            (record.time === undefined || record.time === 0) &&
            (record.next_time === undefined || record.next_time === 0)
        ) {
            record.time = sceneTime
            record.next_time = 0
            changed = true
        }
        if (spawner?.objectType !== 50) continue
        const phase = campaignSceneGroupPhase(tables, state, run, row, record, waves)
        const group = tables.find('world_enemy_group', row.expandId)
        const packs = String(group?.enemyList ?? '')
            .split('|')
            .filter(Boolean)
        ensure(packs.length > 0 && packs.length <= 24, 'Campaign enemy group unavailable', ErrorCode.GameConfig)
        groupMembers ??= indexCombatGroupMembers(battle)
        activateSceneCombatGroup(state, run, row, packs, {
            kind: 'story',
            phase,
            active: record.active,
            activatedAtMs: activationMs,
            groupMembers,
        })
        if (inactiveCampaignEnemyGroup(tables, state, ((3n << 56n) | BigInt(row.id)).toString())) {
            if (record.expand_data?.battle_group) {
                const { battle_group, ...other } = record.expand_data
                record.expand_data = other
                changed = true
            }
            continue
        }
        // CBT3 adds 10 to next_time before testing it against time. With
        // both fields omitted, inactive waves enter its already-expired refresh
        // queue and lose server data. A run timestamp makes next_time=0 stay
        // outside that queue; a new run still resets objects normally.
        record.time = run.start_time
        record.next_time = 0
        const monsters = packs.map((_, slot) => {
            const uid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()
            const definition = enemyDefinition(tables, state, uid)
            ensure(definition, 'Campaign enemy attributes unavailable', ErrorCode.NoEnemyConf)
            const entity = (battle.entities[uid] = combatEntityView(battle, uid) ?? {
                uuid: uid,
                ...definition,
                hp: definition.max_hp,
                sp: 0,
                alive_state: 0,
                updated_at: run.start_time,
            })
            return {
                uid,
                obj_type: 3,
                id: definition.config_id,
                enemy_pack: definition.pack_id,
                level: definition.level,
                hp: entity.hp,
                obj_key: { obj_id: row.id, obj_index: slot, group_id: row.expandId },
                move: { pos: record.pos, move_status: 1, area_id: state.world.area_id },
            }
        })
        record.expand_data = {
            ...(record.expand_data ?? {}),
            battle_group: {
                monsters,
                // The loop above already resolved all members of this group.
                world_indexes: visibleEnemySlots(monsters, battle.entities),
            },
        }
    }
    const records = worldView(state)
    if (run.stage_conditions) {
        const plan = storyCampaignStagePlan(tables, run),
            all = new Set(plan.flat().map((row) => row.id)),
            active = new Set((plan[run.stage_index ?? 0] ?? []).map((row) => row.id)),
            finished = new Set(
                plan
                    .slice(0, run.stage_index ?? 0)
                    .flat()
                    .map((row) => row.id),
            )
        const pending = run.victory_stage_count
            ? plan[run.stage_index ?? 0]?.find((r) => !campaignStageSatisfied(tables, state, [r]))
            : undefined
        if (run.victory_stage_count && (run.stage_index ?? 0) >= plan.length)
            for (const row of campaignStagePlan(tables, run.map_id).slice(plan.length).flat())
                records[run.map_id + ':' + row.id].active = true
        for (const row of rows) {
            if (campaignFriendlyGroupAvailable(tables, state, row) && !records[run.map_id + ':' + row.id].complete)
                records[run.map_id + ':' + row.id].active = true
            if (all.has(row.id)) {
                const record = records[run.map_id + ':' + row.id]
                // The client graph advances commonTag waves on each object's complete
                // event, even when one condition requires multiple groups.
                const complete =
                    finished.has(row.id) || (active.has(row.id) && campaignStageSatisfied(tables, state, [row]))
                record.active = active.has(row.id) && !complete && (!run.victory_stage_count || row.id === pending?.id)
                // Overwrite legacy ID-order flags, including false: they may
                // incorrectly mark a still-living current/future wave complete.
                record.complete = complete
                record.state_data = { ...record.state_data, step: complete ? 1 : 0, complete }
                if (record.expand_data?.battle_group)
                    record.expand_data.battle_group.monsters = record.expand_data.battle_group.monsters.map(
                        (monster) => ({ ...monster, hp: combatEntityView(battle, monster.uid)?.hp ?? monster.hp }),
                    )
            }
        }
    }
    run.scene_objects = rows.map((row) => records[`${run.map_id}:${row.id}`])
    return changed
}

export function storySceneDefeated(tables, state) {
    const run = state.storyCampaign
    if (run?.task_ids?.length) {
        const dungeon = tables.find('dungeon', run.dungeon_id)
        if (dungeon?.victoryCondition === '' || dungeon?.victoryCondition?.startsWith('2500#'))
            return currentTaskChainFinished(tables, state, run)
        const [kind, taskId] = String(dungeon.victoryCondition).split('#').map(Number)
        if (kind === 2506) return storyCampaignStorySatisfied(tables, state)
        return (
            kind === 2007 &&
            run.task_ids.includes(taskId) &&
            (state.taskRecords ?? []).some((record) => record.task_id === taskId && record.count > 0)
        )
    }
    if (run?.local_playable_condition) return localCampaignSatisfied(tables, state)
    if (!run || state.world.map_id !== run.map_id || state.combat?.map_id !== run.map_id) return false
    if (run.stage_conditions)
        return storyCampaignStagePlan(tables, run).every((rows) => campaignStageSatisfied(tables, state, rows))
    const scene = tables.find('dungeon_scene', run.map_id)
    const [kind, spawner, , , count] = run.teaching_id
        ? teachingSceneVictory(tables, scene)
        : String(scene?.victoryCondition).split('#').map(Number)
    if (kind !== 2500 || count <= 0) return false
    const groups = tables.get(`worldmap_${run.map_id}`).filter((row) => row.spawnerId === spawner)
    return (
        groups.length === count &&
        groups.every((row) => {
            const slots = String(tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
                .split('|')
                .filter(Boolean)
            return (
                slots.length > 0 &&
                slots.every(
                    (_, slot) =>
                        state.combat.entities[((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()]?.hp ===
                        0,
                )
            )
        })
    )
}
