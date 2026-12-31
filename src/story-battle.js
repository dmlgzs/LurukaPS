import { pushEnemyBattleInfo } from './combat-hp-wire.js'
import { ErrorCode } from './error-codes.js'
import { finishEnemyGroupRelations } from './handlers/world-combat.js'
import fs from 'node:fs'
import { ensure } from './handlers/common.js'
import { TaskGraphs, nodeConditions, asList } from './tasks.js'
import { WorldObjectCatalog } from './world-objects.js'
import { alliedCombatUnit, enemyDefinition } from './enemy-state.js'
import { u64, combatState } from './combat-state.js'
import { guidedKillRule } from './guided-conditions.js'
import { recordGuidedKill, guidedKillMatchesTarget } from './task-kills.js'
import { taskEnemyGroups } from './task-enemy-groups.js'
import { worldView } from './world-object-draft.js'
import { recordCombatEnemyDeath } from './combat-enemy-lifecycle.js'
import { teachingKillReady } from './teaching-kill-conditions.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { settleStoryCampaignScene, syncStoryCampaignDeaths, endStoryCampaignScene } from './handlers/story-campaign.js'
import { observeArtifactSource } from './source-diagnostics.js'
import currentFsms from '../configs/current-battle-fsm-trials.json' with { type: 'json' }
export function activeStoryGroup(tables, state, def, world, graphs) {
    for (const task of state.tasks)
        for (const node of task.nodes) {
            if (!node.client_before) continue
            const graph = graphs.get(task.task_id)
            for (const q of nodeConditions(graph.nodes.get(node.node_id))) {
                const b = q.__type_TaskConditionBaseData,
                    battle = b?.__type_TaskCondBattleTriggerData
                if (
                    q.conditionId === 2500 &&
                    b.mapData?.sceneId === state.world.map_id &&
                    battle?.npcId === def.object_id &&
                    battle.checkNameType === 5
                ) {
                    const row = world.find('worldmap_' + state.world.map_id, def.object_id)
                    return { task, group: row && tables.find('world_enemy_group', row.expandId) }
                }
                const scopedDungeon =
                    state.storyCampaign?.map_id === state.world.map_id &&
                    state.storyCampaign.status === 2 &&
                    state.storyCampaign.task_ids?.includes(task.task_id) &&
                    (!b?.mapData?.sceneId || b.mapData.sceneId === state.world.map_id)
                if (
                    q.conditionId === 2518 &&
                    ((b?.mapData?.sceneId === state.world.map_id && b.mapData.targetId === def.object_id) ||
                        scopedDungeon)
                ) {
                    const rule = guidedKillRule(b.__type_TaskCondGuidedAchievementsData?.achievId)
                    const row = world.find('worldmap_' + state.world.map_id, def.object_id)
                    const runtime =
                        worldView(state)?.[state.world.map_id + ':' + def.object_id] ??
                        state.storyCampaign?.scene_objects?.find((item) => item.obj_id === def.object_id)
                    const actor = runtime?.expand_data?.battle_group?.monsters?.find((item) => item.uid === def.uuid)
                    const controlled = taskEnemyGroups(tables, state).find(
                        (item) => item.taskId === task.task_id && item.objectId === def.object_id,
                    )
                    const groupId = controlled?.groupId ?? actor?.obj_key?.group_id ?? row?.expandId
                    const group = groupId && tables.find('world_enemy_group', groupId)
                    if (rule && group && guidedKillMatchesTarget(tables, state, def, rule, world))
                        return { task, group }
                }
                const enemies = b?.__type_TaskCondEnemiesGroupData
                if (![2519, 2520].includes(q.conditionId) || !enemies) continue
                const groups = [...asList(enemies.enemiesDatas)]
                if (enemies.useExistEnemy && enemies.createNpcId === def.object_id)
                    groups.push(
                        ...graph.controllers
                            .filter((c) => taskOverrideNodeIds(c).includes(node.node_id))
                            .flatMap((c) => asList(c.__type_TaskCreateBattleUnitDataController?.enemiesDatas)),
                    )
                const data = groups.find((g) => g?.sceneId === state.world.map_id && g.createNpcId === def.object_id)
                if (data)
                    return {
                        task,
                        group: tables.find('world_enemy_group', data.__type_TaskEnemiesOverrideData?.enemiesGroupId),
                    }
            }
        }
    return null
}
const source = JSON.parse(fs.readFileSync(new URL('../configs/battle-config/story-kill-rules.json', import.meta.url)))
const positive = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff
ensure(
    source &&
        typeof source === 'object' &&
        !Array.isArray(source) &&
        source.schemaVersion === 1 &&
        source.origin === 'CURRENT_CLIENT_STATIC' &&
        observeArtifactSource('story-kill-rules', source) &&
        Array.isArray(source.profiles) &&
        source.profiles.length > 0 &&
        new Set(source.profiles.map((row) => row?.battleFsmType)).size === source.profiles.length &&
        source.profiles.every(
            (row) =>
                row &&
                positive(row.battleFsmType) &&
                typeof row.sourcePath === 'string' &&
                row.sourcePath.endsWith('.asset') &&
                /^[a-f0-9]{64}$/.test(row.sourceSha256) &&
                /^[a-f0-9]{64}$/.test(row.sourceGraphSha256) &&
                Array.isArray(row.rules) &&
                row.rules.length > 0 &&
                row.rules.every(
                    (rule) =>
                        rule &&
                        typeof rule.fsmNode === 'string' &&
                        ['story', 'client-condition'].includes(rule.validation) &&
                        Array.isArray(rule.stories) &&
                        rule.stories.every(positive) &&
                        new Set(rule.stories).size === rule.stories.length &&
                        (rule.validation !== 'story' || rule.stories.length > 0),
                ),
        ),
    'Current story-kill source catalogue is malformed',
    ErrorCode.GameConfig,
)
const profiles = source.profiles
export function registerStoryBattle(on, tables) {
    const world = new WorldObjectCatalog(tables),
        graphs = new TaskGraphs(tables)
    on('StoryKill', (c, r) => {
        const ids = [...new Set((r.guid ?? []).map(u64))]
        ensure(ids.length > 0 && ids.length <= 64, 'Invalid story-kill targets')
        const battle = combatState(c.state, c.now),
            infos = []
        for (const uuid of ids) {
            const key = `${c.state.world.map_id}:${uuid}`,
                existing = battle.entities[uuid]
            if (c.state.storyKillReceipts?.[key] && existing?.hp === 0) continue
            const def = enemyDefinition(tables, c.state, uuid)
            ensure(def, 'Unknown story-kill target')
            // The client sends every entity still present in the battle group,
            // including already dead members. Do not re-authorize a no-op kill.
            if (
                existing?.hp === 0 &&
                existing.alive_state === 1 &&
                !existing.captured &&
                existing.pack_id === def.pack_id
            )
                continue
            const teaching = teachingKillReady(tables, c.state, def.object_id, c.now, c.arena_now_ms)
            const target =
                    activeStoryGroup(tables, c.state, { ...def, uuid }, world, graphs) ??
                    (teaching ? { group: teaching.group } : null),
                group = target?.group
            const profile = profiles.find((p) => p.battleFsmType === group?.battleFsmType)
            ensure(group?.canForceKill === 1 && profile, 'Enemy group has no configured story kill')
            const binding = currentFsms.fsms.find((row) => row.id === profile.battleFsmType)
            // Only the used graph is bound. Unrelated catalogue additions and
            // application/package labels must not invalidate a known rule.
            ensure(
                binding?.status === 'parsed' &&
                    binding.path === profile.sourcePath &&
                    binding.assetSha256 === profile.sourceSha256 &&
                    binding.graphSha256 === profile.sourceGraphSha256,
                'Story-kill graph differs from the current source catalogue; regenerate its rule',
                ErrorCode.GameConfig,
            )
            const rules = profile.rules.filter((rule) => !rule.validation || rule.validation === 'story')
            ensure(
                teaching || rules.length > 0,
                'Story-kill client-condition validation is not implemented',
                ErrorCode.FunctionClosed,
            )
            const available = rules.filter((rule) => rule.stories.every((id) => tables.find('story', id)))
            ensure(
                teaching || available.length > 0,
                'Story-kill prerequisite configuration is unavailable',
                ErrorCode.StoryConfNotExist,
            )
            const matchedRule = available.find(
                (rule) => rule.stories.length && rule.stories.every((id) => c.state.storyIds?.includes(id)),
            )
            ensure(teaching || matchedRule, 'Required battle story has not played')
            ensure(target, 'Story-kill objective is not active')
            battle.entities[uuid] = { ...existing, ...def, uuid, hp: 0, alive_state: 1, updated_at: c.now }
            recordCombatEnemyDeath(c.state, uuid, battle.entities[uuid])
            if ((existing?.hp ?? def.max_hp) > 0 && !alliedCombatUnit(def, tables.find('enemy_pack', def.pack_id)))
                recordGuidedKill(tables, c.state, battle.entities[uuid], c.now)
            c.state.storyKillReceipts ??= {}
            c.state.storyKillReceipts[key] = {
                story_ids: matchedRule?.stories ?? [],
                time: c.now,
                ...(teaching
                    ? { teaching_id: c.state.storyCampaign.teaching_id, source: teaching.rule.sourceSha256 }
                    : {}),
            }
            infos.push({ uuid, hp: 0, sp: 0, alive_state: 1, reason: 0 })
        }
        if (infos.length) pushEnemyBattleInfo(c, { infos })
        // Scripted kills must finish the same group relation as damage kills.
        // Only a fully defeated configured group emits the reset; retries can
        // also repair a prior death whose relation cleanup was omitted.
        for (const uuid of ids) finishEnemyGroupRelations(c, uuid)
        const run = c.state.storyCampaign
        const advanced = run?.teaching_id && settleStoryCampaignScene(c)
        if (run && !advanced && infos.length) syncStoryCampaignDeaths(c, new Set(infos.map((info) => info.uuid)))
        if (run?.teaching_id) {
            if (run.pending_end_scene === run.map_id && run.completed_scenes.includes(run.map_id)) {
                delete run.pending_end_scene
                endStoryCampaignScene(c, { result: 3 })
            }
        }
        return {}
    })
}
