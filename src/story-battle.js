import { pushEnemyBattleInfo } from './combat-hp-wire.js'
import { ErrorCode } from './error-codes.js'
import { finishEnemyGroupRelations } from './handlers/world-combat.js'
import fs from 'node:fs'
import { ensure } from './handlers/common.js'
import { TaskGraphs, nodeConditions, asList } from './tasks.js'
import { WorldObjectCatalog } from './world-objects.js'
import { enemyDefinition } from './enemy-state.js'
import { u64, combatState } from './combat-state.js'
import { createHash } from 'node:crypto'
import { guidedKillRule } from './guided-conditions.js'
import { recordGuidedKill, guidedKillMatchesTarget } from './task-kills.js'
import { taskEnemyGroups } from './task-enemy-groups.js'
import { worldView } from './world-object-draft.js'
import { recordCombatEnemyDeath } from './combat-enemy-lifecycle.js'
import { teachingKillReady } from './teaching-kill-conditions.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { settleStoryCampaignScene, endStoryCampaignScene } from './handlers/story-campaign.js'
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
            if ((existing?.hp ?? def.max_hp) > 0) recordGuidedKill(tables, c.state, battle.entities[uuid], c.now)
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
        if (c.state.storyCampaign?.teaching_id) {
            settleStoryCampaignScene(c)
            const run = c.state.storyCampaign
            if (run.pending_end_scene === run.map_id && run.completed_scenes.includes(run.map_id)) {
                delete run.pending_end_scene
                endStoryCampaignScene(c, { result: 3 })
            }
        }
        return {}
    })
}
export function recoverFailedStoryKills(c, protocol, filename, handler) {
    let records
    try {
        if (!filename || !fs.existsSync(filename) || fs.statSync(filename).size > 8 * 1024 * 1024) return 0
        records = fs
            .readFileSync(filename, 'utf8')
            .split(/\r?\n/)
            .flatMap((line) => {
                try {
                    return [JSON.parse(line)]
                } catch {
                    return []
                }
            })
    } catch {
        return 0
    }
    const graphs = new TaskGraphs(c.tables),
        world = new WorldObjectCatalog(c.tables)
    let count = 0
    for (const record of records) {
        if (
            record.phase !== 'dispatch' ||
            record.account_id !== c.id ||
            record.message_id !== 10799 ||
            record.error_code !== ErrorCode.InvalidArgument ||
            record.error !== 'Enemy group has no configured story kill' ||
            !Array.isArray(record.request?.guid)
        )
            continue
        const request = { guid: record.request.guid },
            time = Date.parse(record.time)
        try {
            if (!request.guid.length || request.guid.length > 64 || !Number.isFinite(time) || time > c.now * 1000)
                continue
            const hash = createHash('sha256')
                .update(protocol.encode(protocol.byId.get(10799).req, request))
                .digest('hex')
            if (hash !== record.payload_sha256) continue
            const targets = request.guid.map((id) => {
                const uuid = u64(id),
                    def = enemyDefinition(c.tables, c.state, uuid)
                return def && activeStoryGroup(c.tables, c.state, { ...def, uuid }, world, graphs)
            })
            if (targets.some((target) => !target || time < (target.task.start_time ?? Infinity) * 1000)) continue
            if (request.guid.every((id) => c.state.storyKillReceipts?.[`${c.state.world.map_id}:${id}`])) continue
            // Reuse normal story/canForceKill/active-target checks; only restore
            // the exact request already rejected in this account's current run.
            const draft = {
                ...c.state,
                combat: c.state.combat
                    ? {
                          ...c.state.combat,
                          entities: { ...c.state.combat.entities },
                      }
                    : undefined,
                storyKillReceipts: { ...c.state.storyKillReceipts },
                taskEvents: { ...c.state.taskEvents },
            }
            handler({ ...c, state: draft, push: () => {} }, request)
            c.state.combat = draft.combat
            c.state.storyKillReceipts = draft.storyKillReceipts
            c.state.taskEvents = draft.taskEvents
            count++
        } catch {
            continue
        }
    }
    return count
}
