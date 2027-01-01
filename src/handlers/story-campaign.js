import activityPolicy from '../../configs/activity-policy.json' with { type: 'json' }
import { activityTaskDungeon } from '../activity-task-dungeons.js'
import { campaignReceiptMillis } from '../solo-campaign-time.js'
import { markAchievementSource, readDraftField } from '../dirty-rows.js'
import { pushEnemyBattleInfo } from '../combat-hp-wire.js'
import { hasWorldDraft, worldView, removeWorld, putWorld } from '../world-object-draft.js'
import { currentEmptyVictoryTaskChain, currentTaskChainFinished } from '../task-chain-completion.js'
import {
    storyCampaignStoryRule,
    storyCampaignStorySatisfied,
    storyCampaignStoryProof,
} from '../story-campaign-story-receipts.js'
import { resetCampaignPlayableEntry, resetPlayableEntries } from '../campaign-playable-ledger.js'
import { combatEntityView, indexCombatGroupMembers } from '../combat-enemy-lifecycle.js'
import { publishPartialDungeonDeaths } from '../dungeon-enemy-visibility.js'
import { activateSceneCombatGroup } from '../scene-combat-group-lifecycle.js'
import { enemyDefinition } from '../enemy-state.js'
import { localCampaignSatisfied } from '../campaign-playable-route.js'
import { registerTeaching } from './teaching.js'
import { creditActivityTeaching, notifyTeachingRewards } from '../activity-teaching.js'
import { ErrorCode } from '../error-codes.js'
import { visibleEnemySlots } from '../enemy-group-visibility.js'
import { storyCampaignStagePlan } from '../table-wave-campaign.js'
import { ensure } from './common.js'
import { campaignStageSatisfied } from '../campaign-stage-plan.js'
import { teachingSceneKillReady } from '../teaching-kill-conditions.js'
import { teachingSceneVictory, teachingSceneExit } from '../teaching-scene-victory.js'
import { syncBattle, syncDungeonEntryBattle, syncDungeonReturnBattle } from '../battle.js'
import {
    detachSceneParty,
    leaveSoloDungeonParty,
    restoreDungeonParty,
    snapshotDungeonParty,
} from '../dungeon-party-return.js'
import { canResumeTaskDungeonOutside } from '../task-dungeon-resume.js'
import { restoreDungeonRestartHeroes, restoreWipedDungeonHeroes } from '../actor-revival.js'
import { restartSingleEntrust } from './entrust.js'
import { finishEnemyGroupRelations, pruneInactiveCampaignRelations } from './world-combat.js'
import { inactiveCampaignEnemyGroup } from '../inactive-campaign-enemies.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { worldSync, WORLD_MAP_CMD_ENTER, publishDungeonMapQuit } from './world.js'
import {
    TaskGraphs,
    activityEntryError,
    activityGuideError,
    nodeConditions,
    acceptTask,
    taskSnapshot,
    reconcileClearedDungeonBefore,
} from '../tasks.js'
import {
    storyCampaignConfig,
    switchStoryScene,
    storyCampaignSnapshot,
    storyCampaignMapUpdate,
    ensureStoryCampaignScene,
    storySceneDefeated,
    campaignEntryTasks,
    storyCampaignReturnWorld,
    resetCampaignTasks,
} from '../story-campaign.js'
import { playableSnapshot } from './playable-lifecycle.js'
import { skipTaskDungeon } from '../task-dungeon-skip.js'
import { finishStoryClock } from '../world-campaign-clock.js'
import { syncStoryInstance } from '../story-instance-history.js'
import { startStoryWaves, expireStoryWaves, storyWaveLimit } from '../story-wave-timeout.js'
import { soloFormationDefeated, storyProtectionDefeated } from '../current-dungeon-failure.js'

export function syncStoryCampaignEnemies(c) {
    const run = c.state.storyCampaign
    if (c.state.combat?.map_id !== run?.map_id) return
    const infos = Object.values(c.state.combat.entities ?? {})
        .filter(
            (enemy) =>
                !inactiveCampaignEnemyGroup(c.tables, c.state, enemy.uuid) &&
                !(run.stage_conditions && worldView(c.state)?.[run.map_id + ':' + enemy.object_id]?.active === false),
        )
        .map((enemy) => ({
            uuid: enemy.uuid,
            hp: enemy.hp,
            sp: enemy.sp ?? 0,
            alive_state: enemy.alive_state ?? (enemy.hp > 0 ? 0 : 1),
            reason: 1,
            ...(enemy.final_blow_guid ? { final_blow_guid: enemy.final_blow_guid } : {}),
        }))
    if (infos.length) pushEnemyBattleInfo(c, { infos }, { before: true })
    pruneInactiveCampaignRelations({ ...c, push: c.pushBefore })
    // Loading recovery uses the same all-slots proof as the death event.
    for (const enemy of Object.values(c.state.combat.entities ?? {}))
        if (enemy.hp === 0 && enemy.alive_state === 1)
            finishEnemyGroupRelations({ ...c, push: c.pushBefore }, enemy.uuid)
}

export function enterStoryCampaignScene(c, r) {
    const run = c.state.storyCampaign
    const requestedScene = r.scene_id || run?.map_id
    ensure(
        run?.status === 2 && run.scenes.includes(requestedScene),
        'Story dungeon is not active',
        ErrorCode.EntrustMapInvalid,
    )
    ensure(!r.creator_id || r.creator_id === c.id, 'Dungeon creator mismatch')
    let party
    if (requestedScene !== run.map_id) {
        ensure(
            run.completed_scenes.includes(run.map_id) &&
                run.scenes.indexOf(requestedScene) === run.scenes.indexOf(run.map_id) + 1,
            'Previous story dungeon scene is not complete',
        )
        const config = storyCampaignConfig(c.tables, run.group_id, run.difficulty)
        const position = c.tables.position(config.scenes.find(({ scene }) => scene.id === requestedScene).point)
        restoreWipedDungeonHeroes(c, run)
        party = detachSceneParty(c)
        switchStoryScene(run, requestedScene)
        Object.assign(c.state.world, position)
    }
    ensureStoryCampaignScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
    c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state, c.arena_now_ms))
    const destination = { ...c, push: c.pushBefore }
    worldSync(destination, {}, WORLD_MAP_CMD_ENTER, false, { preparedDungeonInfo: true })
    restoreDungeonParty(destination, party)
    syncBattle(destination)
    syncStoryCampaignEnemies(c)
    return {}
}

export function expireStoryWaveRequest(c) {
    if (!expireStoryWaves(c.state, c.receivedAtMs ?? c.arena_now_ms ?? c.now * 1000)) return false
    c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
    return true
}

export function settleStoryCampaignDefeat(c, { fallen, deaths }) {
    const run = c.state.storyCampaign
    if (!(deaths ? storyProtectionDefeated(c, run, deaths) : soloFormationDefeated(c, run, fallen))) return false
    // A final clear may still be waiting for the client's 9507 or 9503.
    if (run.task_ids?.length ? storySceneDefeated(c.tables, c.state) : completedCampaignRoute(run)) return false
    run.status = 4
    delete run.pending_end_scene
    finishStoryClock(c, run)
    c.push('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
    return true
}

// A stage transition already publishes the whole scene. For other accepted
// deaths, leave task progression and exit activation to their own callbacks.
export function syncStoryCampaignDeaths(c, deaths) {
    const run = c.state.storyCampaign
    if (
        !deaths.size ||
        run?.status !== 2 ||
        run.map_id !== c.state.world.map_id ||
        run.map_id !== c.state.combat?.map_id ||
        run.completed_scenes.includes(run.map_id)
    )
        return
    const groups = new Set()
    for (const id of deaths) {
        const enemy = combatEntityView(c.state.combat, id)
        if (enemy?.object_id && enemy.hp === 0 && enemy.alive_state === 1 && !enemy.captured)
            groups.add(enemy.object_id)
    }
    const scene = publishPartialDungeonDeaths(c, run, [...groups], deaths)
    if (scene) run.scene_objects = scene
}

function publishStoryStage(c) {
    c.push('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state, c.arena_now_ms))
    c.push('CSProtoWorldMapSync', storyCampaignMapUpdate(c.state.storyCampaign, c.id))
}

export function settleStoryCampaignScene(c, { interaction = false } = {}) {
    // Most calls have nothing to settle. Do not copy the whole run for them.
    const saved = readDraftField(c.state, 'storyCampaign')
    if (!saved || (saved.task_ids?.length && !saved.local_playable_condition)) return false
    const run = c.state.storyCampaign
    if (run?.local_playable_condition) return settlePlayableCampaign(c)
    if (run?.task_ids?.length) return false // This variant is completed by its dungeon_task chain, not wave deaths.
    if (!run || run.status !== 2 || run.completed_scenes.includes(run.map_id) || c.state.combat?.map_id !== run.map_id)
        return false
    if (run.stage_conditions) {
        const plan = storyCampaignStagePlan(c.tables, run),
            before = run.stage_index ?? 0
        const objectCompleted = (plan[before] ?? []).some(
            (row) =>
                !worldView(c.state)?.[run.map_id + ':' + row.id]?.complete &&
                campaignStageSatisfied(c.tables, c.state, [row]),
        )
        while (
            (run.stage_index ?? 0) < plan.length &&
            campaignStageSatisfied(c.tables, c.state, plan[run.stage_index ?? 0])
        )
            run.stage_index = (run.stage_index ?? 0) + 1
        if ((run.stage_index ?? 0) === before && !objectCompleted) return false
        if (run.stage_index === plan.length && !run.completed_scenes.includes(run.map_id))
            run.completed_scenes.push(run.map_id)
        ensureStoryCampaignScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
        if (interaction && before === 0) startStoryWaves(c, run, plan)
        // CBT3 DungeonPlayingManager dispatches the victory graph on state 3.
        // The final scene status alone cannot start its ending story.
        if (
            run.map_id === run.scenes.at(-1) &&
            run.scenes.every((id) => run.completed_scenes.includes(id)) &&
            storySceneDefeated(c.tables, c.state)
        ) {
            run.status = 3
            finishStoryClock(c, run)
            creditStoryCampaign(c, run.dungeon_id)
        }
        publishStoryStage(c)
        return true
    }
    const scene = c.tables.find('dungeon_scene', run.map_id)
    const [kind, spawner, , , count] = run.teaching_id
        ? teachingSceneVictory(c.tables, scene)
        : String(scene?.victoryCondition).split('#').map(Number)
    const waves = c.tables
        .get(`worldmap_${run.map_id}`)
        .filter((row) => row.spawnerId === spawner)
        .sort((a, b) => a.id - b.id)
    if (kind !== 2500 || waves.length !== count) return false
    let advanced = false
    while ((run.stage_index ?? 0) < waves.length) {
        const row = waves[run.stage_index ?? 0]
        const slots = String(c.tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
            .split('|')
            .filter(Boolean)
        if (
            !slots.length ||
            !slots.every(
                (_, slot) =>
                    c.state.combat.entities[((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()]?.hp ===
                    0,
            )
        )
            break
        run.stage_index = (run.stage_index ?? 0) + 1
        advanced = true
    }
    if (!advanced) return false
    const groupMembers = indexCombatGroupMembers(c.state.combat)
    if (!hasWorldDraft(c.state)) c.state.worldObjects = { ...c.state.worldObjects }
    for (const row of c.tables.get(`worldmap_${run.map_id}`)) {
        if (c.tables.find('world_spawner', row.spawnerId)?.objectType !== 50) continue
        const key = `${run.map_id}:${row.id}`,
            old = worldView(c.state)[key]
        if (!old) continue
        const index = waves.findIndex((entry) => entry.id === row.id)
        const complete = index < run.stage_index
        const active = index === run.stage_index
        const packs = String(c.tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
            .split('|')
            .filter(Boolean)
        activateSceneCombatGroup(c.state, run, row, packs, {
            kind: 'story',
            groupMembers,
            phase: `legacy-wave:${index}`,
            active,
            activatedAtMs: campaignReceiptMillis(c),
        })
        const states = Object.create(null)
        const record = {
            ...old,
            active,
            complete,
            state_data: { ...old.state_data, step: complete ? 1 : 0, complete },
            expand_data: {
                ...old.expand_data,
                battle_group: {
                    ...old.expand_data?.battle_group,
                    monsters:
                        old.expand_data?.battle_group?.monsters?.map((monster) => {
                            states[monster.uid] = combatEntityView(c.state.combat, monster.uid)
                            if (!states[monster.uid] && active) {
                                const definition = enemyDefinition(c.tables, c.state, monster.uid)
                                ensure(
                                    definition,
                                    'Campaign reactivated enemy attributes unavailable',
                                    ErrorCode.NoEnemyConf,
                                )
                                states[monster.uid] = c.state.combat.entities[monster.uid] = {
                                    uuid: monster.uid,
                                    ...definition,
                                    hp: definition.max_hp,
                                    sp: 0,
                                    alive_state: 0,
                                    updated_at: c.now,
                                }
                            }
                            return { ...monster, hp: states[monster.uid]?.hp ?? monster.hp }
                        }) ?? [],
                },
            },
        }
        // This legacy wave path updates HP without calling the scene builder.
        // Recompute visibility too, rather than copying the previous live list.
        record.time = run.start_time
        record.next_time = 0
        record.expand_data.battle_group.world_indexes = visibleEnemySlots(
            record.expand_data.battle_group.monsters,
            states,
        )
        putWorld(c.state, key, record)
    }
    if (run.stage_index === waves.length && storySceneDefeated(c.tables, c.state)) {
        run.completed_scenes.push(run.map_id)
        const exit = run.teaching_id ? teachingSceneExit(c.tables, scene) : null
        if (exit?.initStatus === 1) {
            const key = run.map_id + ':' + exit.id
            const door = worldView(c.state)[key]
            if (door && !door.active) putWorld(c.state, key, { ...door, active: true })
        }
    }
    run.scene_objects = c.tables.get(`worldmap_${run.map_id}`).map((row) => {
        const { claims, ...object } = worldView(c.state)[`${run.map_id}:${row.id}`]
        return object
    })
    publishStoryStage(c)
    if (!run.completed_scenes.includes(run.map_id)) {
        const next = waves[run.stage_index]
        const infos = Object.values(c.state.combat.entities)
            .filter((enemy) => enemy.object_id === next.id)
            .map((enemy) => ({
                uuid: enemy.uuid,
                hp: enemy.hp,
                sp: enemy.sp ?? 0,
                alive_state: enemy.alive_state ?? 0,
                reason: 1,
            }))
        if (infos.length) pushEnemyBattleInfo(c, { infos })
    }
    return true
}

function settlePlayableCampaign(c) {
    const run = c.state.storyCampaign
    if (run.status !== 2 || run.map_id !== c.state.world.map_id) return false
    const plan = storyCampaignStagePlan(c.tables, run),
        before = run.stage_index ?? 0
    while (
        (run.stage_index ?? 0) < plan.length &&
        campaignStageSatisfied(c.tables, c.state, plan[run.stage_index ?? 0])
    )
        run.stage_index = (run.stage_index ?? 0) + 1
    const won = localCampaignSatisfied(c.tables, c.state)
    if (won) {
        run.completed_scenes = [...run.scenes]
        run.status = 3
        finishStoryClock(c, run)
        creditStoryCampaign(c, run.dungeon_id)
    }
    if (!won && before === (run.stage_index ?? 0)) return false
    ensureStoryCampaignScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
    publishStoryStage(c)
    return true
}

function creditStoryCampaign(c, dungeonId) {
    const teaching = c.state.storyCampaign?.teaching_id
    if (teaching) {
        const activityChanged = creditActivityTeaching(c.tables, c.state, c.state.storyCampaign)
        const records = readDraftField(c.state, 'teachingRecords') ?? []
        const firstClear = !records.includes(teaching)
        syncStoryInstance(c, c.state.storyCampaign)
        if (!firstClear && !activityChanged) return false
        if (firstClear) {
            const train = c.tables.get('train_task').find((row) => row.taskid === teaching)
            ensure(train, 'Unknown teaching task', ErrorCode.TrainTaskConfNone)
            c.state.storyCampaign.rewards = grantRewards(c.tables, c.state, parseRewards(train.passReward))
            c.state.teachingRecords = [...records, teaching]
            c.pushBefore('CSProtoTeachInfoSync', { u32s: c.state.teachingRecords })
            if (c.state.storyCampaign.rewards.length) c.pushBefore('CSProtoSyncPlayerData', c.state.player)
        }
        notifyTeachingRewards(c, teaching)
        return true
    }
    // Battle reports borrow the published ledger. Own only its container
    // and this receipt; other dungeon records stay shared and untouched.
    const previous = readDraftField(c.state, 'storyCampaignClears') ?? {},
        existing = previous[dungeonId],
        clear = { ...(existing ?? { count: 1, time: c.now }) }
    c.state.storyCampaignClears = { ...previous, [dungeonId]: clear }
    const mapping = c.tables.get('dungeon_task').find((row) => row.dungeonId === dungeonId)
    const ids = String(mapping?.taskIds ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    const [kind, victoryTask] = String(c.tables.find('dungeon', dungeonId)?.victoryCondition ?? '')
        .split('#')
        .map(Number)
    const guide = kind === 2500 && ids.length ? activityTaskDungeon(c.tables, dungeonId) : null
    const currentChain = guide ? [guide.task] : currentEmptyVictoryTaskChain(c.tables, dungeonId)
    if (!clear.task_proof && currentChain && currentTaskChainFinished(c.tables, c.state, c.state.storyCampaign))
        clear.task_proof = { victory_task_id: currentChain.at(-1), task_ids: [...currentChain] }
    if (
        !clear.task_proof &&
        kind === 2007 &&
        ids.length &&
        ids.at(-1) === victoryTask &&
        ids.every((id) => (c.state.taskRecords ?? []).some((record) => record.task_id === id && record.count > 0))
    )
        clear.task_proof = { victory_task_id: victoryTask, task_ids: ids }
    if (kind === 2506) clear.story_proof = storyCampaignStoryProof(c.tables, c.state)
    const graphs = new TaskGraphs(c.tables)
    for (const task of campaignEntryTasks(c.tables, c.state, dungeonId))
        for (const node of task.nodes) reconcileClearedDungeonBefore(c.tables, graphs.get(task.task_id), node, c.state)
    if (existing) return false
    syncStoryInstance(c, c.state.storyCampaign)
    if (guide) return true
    const exp = c.tables.find('dungeon', dungeonId)?.userExp
    if (exp > 0) {
        const rewards = grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: 10, itemnum: exp }])
        if (c.state.storyCampaign) c.state.storyCampaign.rewards = rewards
        c.pushBefore?.('CSProtoSyncPlayerData', { basic_info: c.state.player.basic_info })
    }
    return true
}

export function settleStoryCampaignStory(c) {
    const run = c.state.storyCampaign
    if (
        !run ||
        run.status !== 2 ||
        !storyCampaignStoryRule(c.tables, run.dungeon_id) ||
        !storyCampaignStorySatisfied(c.tables, c.state)
    )
        return false
    run.completed_scenes = [...run.scenes]
    run.status = 3
    finishStoryClock(c, run)
    creditStoryCampaign(c, run.dungeon_id)
    c.push('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
    return true
}

export function recoverStoryCampaignClear(c) {
    if (c.state.storyCampaignClears?.[10010]) return false
    const task = c.state.tasks?.find((entry) => entry.task_id === 106014)
    if (!task?.nodes.some((node) => node.node_id === 11)) return false
    const run = c.state.storyCampaign
    if (run?.dungeon_id !== 10010 || ![2, 3].includes(run.status)) return false
    const dungeon = c.tables.find('dungeon', run.dungeon_id)
    const expected = storyCampaignConfig(c.tables, dungeon.groupId, dungeon.dungeonGroupOrder).scenes.map(
        ({ scene }) => scene.id,
    )
    // Persistent world-object deaths may belong to an exited or older attempt.
    // Never turn those raw records into a clear. An active complete current
    // route and its final-scene battle proof must still agree on recovery.
    if (
        JSON.stringify(run.scenes) !== JSON.stringify(expected) ||
        !completedCampaignRoute(run) ||
        !storySceneDefeated(c.tables, c.state)
    )
        return false
    return creditStoryCampaign(c, 10010)
}

function completedCampaignRoute(run) {
    return run.map_id === run.scenes.at(-1) && run.scenes.every((id) => run.completed_scenes.includes(id))
}

export function endStoryCampaignScene(c, r) {
    const run = c.state.storyCampaign
    if (expireStoryWaveRequest(c)) return {}
    if (run?.status === 4 && (r.result === 3 || r.result === 4) && c.state.world.map_id === run.map_id) return {}
    ensure(
        (run?.status === 2 || (run?.status === 3 && r.result === 3)) && c.state.world.map_id === run.map_id,
        'No active story dungeon',
    )
    ensure([1, 3, 4].includes(r.result), 'Invalid dungeon result')
    if (r.result === 3) {
        if (
            run.teaching_id &&
            !storySceneDefeated(c.tables, c.state) &&
            teachingSceneKillReady(c.tables, c.state, c.now, c.arena_now_ms)
        ) {
            // The teaching challenge can report success before its FSM's
            // delayed StoryKillReq. ACK this verified intent, but do not grant
            // a clear or allow the next scene until the configured kill arrives.
            run.pending_end_scene = run.map_id
            return {}
        }
        ensure(
            run.task_ids?.length ? storySceneDefeated(c.tables, c.state) : run.completed_scenes.includes(run.map_id),
            'Story dungeon enemies are not defeated',
        )
        if (run.task_ids?.length || completedCampaignRoute(run)) {
            run.status = 3
            finishStoryClock(c, run)
            creditStoryCampaign(c, run.dungeon_id)
        }
    } else {
        run.status = r.result
        finishStoryClock(c, run)
    }
    c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
    return {}
}

function restoreStoryExterior(c, run) {
    Object.assign(c.state.world, storyCampaignReturnWorld(c.tables, c.state, run))
    // An activity guide can explicitly wait for a configured exterior scene
    // after its dungeon condition. Respect that return point only after a
    // verified clear; a manual/failed exit still returns to its entrance.
    if (run.status === 3) {
        const point = c.activityCatalog?.guideReturnPoint(c.state, c.now, run.dungeon_id)
        if (point) Object.assign(c.state.world, c.tables.position(point))
    }
    delete c.state.storyCampaign
    return resetCampaignTasks(c.tables, c.state, run)
}

export function resumeWonTaskDungeon(c) {
    if (!canResumeTaskDungeonOutside(c.tables, c.state)) return
    const run = c.state.storyCampaign
    // Cold login publishes the final vitals and buffs in its own snapshot.
    restoreWipedDungeonHeroes({ ...c, pushBefore: () => {} }, run)
    const party = run.return_party ?? snapshotDungeonParty(c)
    restoreStoryExterior(c, run)
    delete c.state.combat
    // Login expires trial formations and publishes the destination once.
    return party
}

export function exitStoryCampaign(c, { ackBeforeReturn = false } = {}) {
    const run = c.state.storyCampaign
    ensure(run, 'No active story dungeon', ErrorCode.EntrustNotInEntrust)
    expireStoryWaveRequest(c)
    if (run.status === 2 && completedCampaignRoute(run) && storySceneDefeated(c.tables, c.state)) {
        run.status = 3
        finishStoryClock(c, run)
        creditStoryCampaign(c, run.dungeon_id)
        c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
    }
    restoreWipedDungeonHeroes(c, run)
    // DungeonManager.ServerInfoSync clears the dungeon task HUD on CST_QUIT
    // only. This notification must not overwrite the earned result below.
    c.pushBefore('CSProtoCampaignInfoSync', { ...storyCampaignSnapshot(c.state, c.arena_now_ms), status: 1 })
    const leaving = { ...c, push: c.pushBefore }
    publishDungeonMapQuit(leaving)
    // A wave trial can use the permanent party without a dungeon_task chain.
    // The return snapshot itself excludes trial actors and removed members.
    const restoreParty = run.return_party ? null : leaveSoloDungeonParty(leaving)
    const reset = restoreStoryExterior(c, run)
    if (reset) {
        c.pushBefore('CSProtoTaskSync', reset)
        c.pushBefore('CSProtoTaskSync', taskSnapshot(c.tables, c.state))
        c.pushBefore('CSProtoPlayableSync', playableSnapshot(c.state))
    }
    delete c.state.combat
    // Only a direct 9503 has the quit callback between departure and CutWorld.
    // An internal recovery or skip retains the calling protocol's ordering.
    const returning = ackBeforeReturn ? { ...c, pushBefore: c.push } : leaving
    const publishWorld = worldSync(returning, {}, WORLD_MAP_CMD_ENTER, true, { deferPublish: true })
    if (run.return_party) {
        restoreDungeonParty(returning, run.return_party)
        if (ackBeforeReturn) snapshotDungeonParty(leaving, true, { includeCooldowns: false })
    } else restoreParty?.(returning)
    syncDungeonReturnBattle(returning, publishWorld)
    return {}
}

export function restartStoryCampaign(c, start) {
    const old = c.state.storyCampaign
    ensure(old, 'No active single campaign', ErrorCode.DungeonNotIn)
    ensure(
        [old.dungeon_id, old.group_id, old.difficulty, old.map_id].every(
            (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff,
        ),
        'Saved single campaign identifiers are malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        c.state.world.map_id === old.map_id,
        'Single campaign restart is outside its scene',
        ErrorCode.NotInDungeonMap,
    )
    ensure(
        !c.state.entrust?.run &&
            !c.state.multiCampaign &&
            !c.state.cultTrial &&
            !c.state.abyssRun &&
            !c.state.sharedTeamRun,
        'Single campaign restart has conflicting scene authority',
        ErrorCode.DungeonNotIn,
    )
    if (old.status === 2 && old.restart_pending_load) {
        const receipt = c.state.lastCampaignRestart
        ensure(
            receipt?.version === 1 &&
                receipt.kind === 'story' &&
                receipt.to_instance_id === old.instance_id &&
                receipt.from_instance_id === old.restart_of,
            'Single restart loading receipt is detached',
            ErrorCode.GameConfig,
        )
        return {}
    }
    ensure(old.status === 4, 'Single campaign has no failed attempt to restart', ErrorCode.DungeonNotIn)
    const config = storyCampaignConfig(c.tables, old.group_id, old.difficulty),
        positive = (value) => Number.isSafeInteger(value) && value > 0,
        instance = old.instance_id,
        next = c.state.nextStoryCampaignInstanceId ?? (instance === undefined ? 1 : instance + 1)
    ensure(
        config.dungeon.id === old.dungeon_id &&
            Array.isArray(old.scenes) &&
            old.scenes.includes(old.map_id) &&
            config.scenes.some((row) => row.scene.id === old.map_id),
        'Saved single campaign route is inconsistent',
        ErrorCode.GameConfig,
    )
    ensure(
        (instance === undefined || positive(instance)) &&
            positive(next) &&
            next < Number.MAX_SAFE_INTEGER &&
            (instance === undefined || next > instance),
        'Single campaign instance counter is damaged or exhausted',
        ErrorCode.GameConfig,
    )
    // PrepareWorld can remove a later room's forced trial group and expose
    // the suspended permanent roster. Heal only the party that actually failed.
    restoreDungeonRestartHeroes(c)
    // The failed room owns its encounter, not the permanent partner's
    // current life. Never replace the suspended exterior party on a retry.
    const party = snapshotDungeonParty(c, false, { includeCooldowns: false })
    const prior = structuredClone(old),
        exterior = structuredClone(storyCampaignReturnWorld(c.tables, c.state, old)),
        previousMapId = c.state.world.map_id,
        reset = resetCampaignTasks(c.tables, c.state, old)
    c.state.nextStoryCampaignInstanceId = next
    delete c.state.storyCampaign
    delete c.state.combat
    // Only this private dungeon's transient objects are reset. Exterior world
    // progress and permanent task/reward/clear ledgers remain independent.
    for (const key of Object.keys(worldView(c.state) ?? {}))
        if (old.scenes.some((map) => key.startsWith(map + ':'))) removeWorld(c.state, key)
    Object.assign(c.state.world, exterior)
    if (reset) {
        c.pushBefore('CSProtoTaskSync', reset)
        c.pushBefore('CSProtoTaskSync', taskSnapshot(c.tables, c.state))
        c.pushBefore('CSProtoPlayableSync', playableSnapshot(c.state))
    }
    // LOCAL configured-entry reset. No official intermediate failure-checkpoint
    // rule has been recovered;reuse the original current entry producer.
    const context = { ...c, previousMapId, campaignRestart: true, deferCampaignPublish: true },
        publish = start(context, prior),
        fresh = c.state.storyCampaign
    ensure(
        typeof publish === 'function' &&
            fresh?.status === 2 &&
            fresh.instance_id === next &&
            fresh.dungeon_id === prior.dungeon_id,
        'Single campaign restart did not prepare a fresh entry',
        ErrorCode.GameConfig,
    )
    fresh.return_world = exterior
    if (prior.return_party) fresh.return_party = prior.return_party
    restoreDungeonParty(context, party, false)
    fresh.restart_of = instance ?? null
    fresh.restart_pending_load = true
    c.state.lastCampaignRestart = {
        version: 1,
        kind: 'story',
        from_instance_id: instance ?? null,
        to_instance_id: fresh.instance_id,
        prior,
    }
    publish()
    return {}
}

export function advanceStoryCampaignTask(c, taskId) {
    const run = c.state.storyCampaign
    if (!run?.task_ids?.includes(taskId) || run.status !== 2) return
    // Validate the admitted route even though the client owns its exit timer.
    storyCampaignConfig(c.tables, run.group_id, run.difficulty)
    const nextIndex = run.task_ids.indexOf(taskId) + 1
    if (nextIndex === run.task_ids.length) {
        if (storyCampaignStoryRule(c.tables, run.dungeon_id)) {
            settleStoryCampaignStory(c)
            return
        }
        ensure(storySceneDefeated(c.tables, c.state), 'Dungeon victory task is incomplete')
        run.completed_scenes = [...run.scenes]
        run.status = 3
        finishStoryClock(c, run)
        creditStoryCampaign(c, run.dungeon_id)
        // DungeonTaskRuntime observes 9853 and sends 9503 after its autoExit
        // delay. Keep the won scene until that request, just like manual exit.
        c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
        return true
    }
    const nextId = run.task_ids[nextIndex]
    if (!c.state.tasks.some((task) => task.task_id === nextId))
        acceptTask(new TaskGraphs(c.tables).get(nextId), c.state, c.now).client_trace = true
    if (run.pending_task_transfer?.task_id === taskId) delete run.pending_task_transfer
    // TaskFinish acknowledges the task, not a scene transfer. Transfers run
    // through the task's configured client action and EnterWorldMap, including
    // moves to intermediate scenes and points unlike the next task checkpoint.
    c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
}

export function registerStoryCampaign(register, tables) {
    const handlers = new Map(),
        on = (name, fn) => {
            handlers.set(name, fn)
            register(name, fn)
        }
    registerTeaching(on, tables)
    on('OneKeySkipDungeonTask', (c, r) =>
        skipTaskDungeon(c, r, {
            credit: creditStoryCampaign,
            exit: exitStoryCampaign,
        }),
    )
    on('CampaignRestart', (c) =>
        c.state.entrust?.run
            ? restartSingleEntrust(c)
            : restartStoryCampaign(c, (context, old) =>
                  old.teaching_id
                      ? handlers.get('TeachStart')(context, {
                            id: old.teaching_id,
                            activity_id: old.teaching_activity ?? 0,
                        })
                      : handlers.get('CampaignCreate')(context, { group_id: old.group_id, difficulty: old.difficulty }),
              ),
    )
    on('CampaignCreate', (c, r) => {
        const config = storyCampaignConfig(tables, r.group_id, r.difficulty)
        const guide = config.taskMapping && activityTaskDungeon(tables, config.dungeon.id)
        if (guide) {
            const error = activityEntryError(guide.activity, c.state, c)
            ensure(error === undefined, 'Activity guide is not open', error)
            ensure(
                !c.activityCatalog.taskDone(c.state, guide.task),
                'Activity guide has already been completed',
                ErrorCode.ActivityConditionNone,
            )
            ensure(
                config.scenes.length === 1 && config.scenes[0].scene.id === guide.map,
                'Activity guide scene mismatch',
                ErrorCode.GameConfig,
            )
        }
        const graphs = new TaskGraphs(tables)
        // A hidden guide remains in the save to resume later. It cannot
        // authorize a fresh dungeon while closed. Another active task for
        // the same dungeon may independently qualify.
        let gateError
        const requiredByTask =
            !!guide ||
            c.state.tasks?.some((task) => {
                if (!task.nodes.length) return false
                const graph = graphs.get(task.task_id)
                const match = task.nodes.some((node) =>
                    nodeConditions(graph.nodes.get(node.node_id)).some(
                        (condition) =>
                            condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData?.dungeonId ===
                            config.dungeon.id,
                    ),
                )
                if (!match) return false
                if (c.campaignRestart && !activityPolicy.guideRetryRequiresOpen) return true
                gateError = activityGuideError(graph, c.state, c)
                return gateError === undefined
            })
        ensure(requiredByTask || gateError === undefined, 'Guide activity is not open for dungeon entry', gateError)
        const [unlockKind, unlockLevel] = String(config.dungeon.unlockCondition).split('#').map(Number)
        ensure(
            requiredByTask && unlockKind === 2004 && c.state.player.basic_info.lv >= unlockLevel,
            'Story dungeon task is not active',
        )
        ensure(!c.state.entrust?.run && !c.state.multiCampaign && !c.state.storyCampaign, 'Another dungeon is active')
        if (config.localPlayableRoute) {
            const next = c.state.nextStoryCampaignInstanceId ?? 1
            ensure(
                Number.isSafeInteger(next) && next > 0 && next < Number.MAX_SAFE_INTEGER,
                'Campaign instance counter is damaged or exhausted',
                ErrorCode.GameConfig,
            )
        }
        // Fresh 9500 leaves the actual exterior before any internal task or
        // roster changes. A 9501 retry already owns its dungeon lifecycle.
        if (!c.campaignRestart) publishDungeonMapQuit({ ...c, push: c.pushBefore })
        // Scene-owned forced formations can replace every slot before quit.
        // Keep the return snapshot independent of temporary trial actors.
        const suspended = config.scenes.every(
            ({ scene }) => scene.trialsId > 0 && tables.find('heropet_interim_group', scene.trialsId)?.force === 1,
        )
        const party = snapshotDungeonParty(c, false, {
            includeCooldowns: suspended,
            suspendEnergy: suspended && !c.campaignRestart,
        })
        const w = c.state.world
        const run = (c.state.storyCampaign = {
            ...(suspended && party ? { return_party: party } : {}),
            dungeon_id: config.dungeon.id,
            group_id: r.group_id,
            difficulty: r.difficulty,
            instance_id: c.state.nextStoryCampaignInstanceId ?? 1,
            scenes: config.scenes.map(({ scene }) => scene.id),
            map_id: config.scenes[0].scene.id,
            completed_scenes: [],
            task_ids: config.taskIds,
            stage_conditions: config.stageConditions,
            victory_stage_count: config.victoryStageCount,
            ...(config.localPlayableRoute
                ? {
                      local_playable_condition: config.localPlayableRoute.local_condition,
                      playable_ids: config.localPlayableRoute.playable_ids,
                      opening_story: config.localPlayableRoute.opening_stories[0],
                      ending_story: config.localPlayableRoute.ending_story,
                      opening_delete_tag: config.localPlayableRoute.delete_tag,
                      playable_successes: {},
                      next_playable_attempt: 0,
                  }
                : {}),
            entry_tasks: config.taskIds.length
                ? structuredClone(campaignEntryTasks(tables, c.state, config.dungeon.id))
                : undefined,
            status: 2,
            start_time: c.now,
            return_world: {
                map_id: w.map_id,
                point_id: w.point_id,
                area_id: w.area_id,
                pos: { ...w.pos },
                angle: w.angle,
            },
        })
        if (run.victory_stage_count) {
            const seconds = storyWaveLimit(tables, run, storyCampaignStagePlan(tables, run))
            if (seconds) run.wave_limit_seconds = seconds
        }
        run.return_world = storyCampaignReturnWorld(tables, c.state, run)
        resetCampaignPlayableEntry(c.state, run)
        if (config.taskIds.length) {
            c.pushBefore('CSProtoTaskSync', {
                del_tasks: config.taskIds,
                del_task_records: config.taskIds,
                del_trace_list: config.taskIds,
            })
            // A fresh run replays its internal task chain. Main story receipts
            // and rewards remain independent from these dungeon-only tasks.
            c.state.tasks = c.state.tasks.filter((task) => !config.taskIds.includes(task.task_id))
            markAchievementSource(c.state, 'completed-task')
            c.state.taskRecords = (c.state.taskRecords ?? []).filter((task) => !config.taskIds.includes(task.task_id))
            const taskPlayables = new Set()
            for (const taskId of config.taskIds)
                for (const node of graphs.get(taskId).nodes.values())
                    for (const condition of nodeConditions(node)) {
                        const base = condition.__type_TaskConditionBaseData
                        for (const id of [
                            base?.__type_TaskCondCompletePlayableData?.playableId,
                            base?.__type_TaskCondPlayableIsFinishData?.playableID,
                            base?.__type_TaskCondPlayableStepData?.playableID,
                        ])
                            if (id) taskPlayables.add(id)
                    }
            resetPlayableEntries(c.state, taskPlayables)
            acceptTask(graphs.get(config.taskIds[0]), c.state, c.now).client_trace = true
            const notifyTask = c.campaignRestart ? c.push : c.pushBefore
            notifyTask('CSProtoTaskSync', { ...taskSnapshot(tables, c.state), new_task_ids: [config.taskIds[0]] })
        }
        c.state.nextStoryCampaignInstanceId = run.instance_id + 1
        Object.assign(w, tables.position(config.scenes[0].point))
        ensureStoryCampaignScene(tables, c.state, c.now, campaignReceiptMillis(c))
        if (run.local_playable_condition) c.pushBefore('CSProtoPlayableSync', playableSnapshot(c.state))
        c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
        // Match 9500: the campaign is known before the ACK, then the
        // active party is primed before CutWorld and synchronized afterwards.
        const entry = c.deferCampaignPublish ? { ...c, push: c.pushBefore } : { ...c, pushBefore: c.push }
        const publishScene = worldSync(
            entry,
            { campaign_start: { group_id: r.group_id, difficulty: r.difficulty } },
            c.campaignRestart && c.previousMapId === c.state.world.map_id ? 49 : WORLD_MAP_CMD_ENTER,
            false,
            { deferPublish: true, preparedDungeonInfo: true },
        )
        if (c.deferCampaignPublish)
            return () => {
                publishScene()
                syncBattle(entry)
                syncStoryCampaignEnemies(entry)
            }
        if (party?.pets.length) restoreDungeonParty(entry, { pets: party.pets }, false)
        syncDungeonEntryBattle(entry, publishScene)
        syncStoryCampaignEnemies(entry)
        return {}
    })
}
