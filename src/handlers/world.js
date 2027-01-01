import { prepareMassKiboScene, publishMassKiboScene } from '../mass-kibo.js'
import { campaignReceiptMillis } from '../solo-campaign-time.js'
import { repairWorldVirtualStates } from '../world-virtual-state.js'
import { refreshRandomHabitats } from '../world-random-habitats.js'
import { resetRefreshLocks } from '../world-refresh-locks.js'
import { retireDepartedEcology } from '../ecology-scene.js'
import { publishSceneEcology, startSceneEcology } from './ecology.js'
import { prepareStaticWildBirths } from '../wild-births.js'
import { prepareWeeklyRareKibo } from '../world-weekly-rare-kibo.js'
import { ensureMapEggs } from '../world-daily-collections.js'
import { refreshWorldEnemyRespawns } from '../world-enemy-respawn.js'
import { reconcileTaskRangeSignals } from '../task-range-signals.js'
import { requestStateWrite } from '../request-writes.js'
import { worldBossDailySnapshot } from '../world-boss-daily.js'
import { refreshWorldBossRespawns } from '../world-boss-respawn.js'
import { observeAcceptedHeroVitals, invalidateTrackedHeroes, invalidateMedicineContext } from '../medicine-state.js'
import { pushSceneMode } from '../scene-mode.js'
import { soloDungeonMember } from '../current-map-attributes.js'
import { publishWorldCampaignClock, retireScenePause } from '../world-campaign-clock.js'
import { pendingChargeActors, publishMountCooldowns, publishReadyChargeCooldowns } from '../hero-cooldowns.js'
import { savedWorldObjectSnapshot } from '../saved-world-objects.js'
import { transferPresentation, worldPositionPayload } from '../world-position-payload.js'
import {
    beginMountActionLifecycle,
    endMountActionLifecycle,
    isCurrentMountAction,
    isExitedMountAction,
} from '../mount-action-lifecycle.js'
import {
    recoverFallPosition,
    acceptFallRecoveryMovement,
    resetFallRecoveryScope,
    latestActorMove,
} from '../fall-recovery.js'
import {
    resetPlayerBattleRelations,
    publishCombatEnemyActivations,
    replayCombatEnemyTerminals,
} from './world-combat.js'
import { ErrorCode } from '../error-codes.js'
import { currentPlayerTransform } from '../player-transform-vitals.js'
import { retirePlayerTransform } from '../player-transform-state.js'
import { currentWorldPlayer } from '../current-world-player.js'
import {
    sceneEntryPoint,
    currentDefaultTransferPoint,
    currentBigMapTransfer,
    currentStuckTransfer,
    isStuckRequest,
    currentCampaignTaskTransferPoint,
    currentCampaignTaskRecoveryPoint,
    currentAbyssEntranceTransferPoint,
} from '../world-point-access.js'
import { checkpointSnapshot } from '../world-checkpoints.js'
import { clearAbyssRuntime, publishAbyssExit } from '../abyss-flow.js'
import { abyssHeroMapElements } from '../abyss-buffs.js'
import { registerExplorationRewards } from './exploration-rewards.js'
import { registerAstraxiom } from '../astraxiom.js'
import { recordNpcArenaMovement } from '../npc-kibo-battle.js'
import { expireArenaTrialTrainer } from '../npc-kibo-trainer.js'
import { activeDormVisit, isDormScene } from '../home-dorm.js'
import { recordWorldDiscovery } from '../world-discovery.js'
import { expireTaskTrialGroup, trialPayload } from './trial-groups.js'
import { currentTaskTransferPoint, validateTaskTransfer } from '../task-scenes.js'
import { currentWorldInteractionTransferPoint } from '../world-interaction-transfer.js'
import { heroBattleLimits, heroModules, publishMountSpeed, syncBattle, syncDungeonReturnBattle } from '../battle.js'
import { detachSceneParty, snapshotDungeonParty, restoreDungeonParty } from '../dungeon-party-return.js'
import { ensure, group, readGroup, pet, syncGroupControl } from './common.js'
import { acceptsMountStatus, mountSelection, clearSceneMount, ownedMount, recordMountChoice } from '../mounts.js'
import { settleMountActionSatiety } from '../mount-satiety.js'
import { requirePlayableRide } from '../playable-mount.js'
import { restoreLegacyHomeFormation } from '../home-formation.js'
import { repairMainHeroType } from '../main-hero.js'
import { campaignSnapshot, entrustChestSnapshot, entrustCorpseSnapshot } from '../entrust.js'
import { u64 } from '../combat-state.js'
import { recoverFormationHp } from '../transpoint-recovery.js'
import { worldHatredSnapshot } from '../player-battle-state.js'
import {
    storyCampaignSnapshot,
    resetCampaignTasks,
    preserveCampaignTaskTransfer,
    ensureStoryCampaignScene,
} from '../story-campaign.js'
import { taskSnapshot } from '../tasks.js'
import { beginSceneTransition, isPreviousSceneMovement, endSceneTransition } from '../scene-transition.js'
import { clearWorldEventRuntime, pruneWorldEventRuntime } from '../world-event-runtime.js'
import { playableSnapshot } from './playable-lifecycle.js'
import { currentPlayableTransferPoint } from '../playable-transfer-points.js'
import { cultTrialSnapshot } from '../cult-trial.js'
import { restoreCultArchiveDisplay } from '../growup-archive.js'
import { clearCultAbilityElements, syncCultAbilityElements } from '../cult-ability-elements.js'
import { prepareHeroGradeScene } from '../hero-grade-elements.js'
import { exitCultTrial } from './cult-trial.js'
import { clearCultFormation } from '../cult-formation.js'
import { cultActivityAttrExtra } from '../cult-activity-attributes.js'
import { takePresentationReturn } from '../presentation-return.js'
import { cultPresentationEntry } from '../cult-presentation-entry.js'
import {
    addWorldMark,
    deleteWorldMarks,
    setWorldMarkTrace,
    updateWorldMarks,
    worldMarkPayload,
} from '../world-marks.js'
import { readDraftField } from '../dirty-rows.js'

export const WORLD_MAP_CMD_ENTER = 256
export const WORLD_MAP_CMD_QUIT = 6

export function publishDungeonMapQuit(c) {
    c.push('CSProtoWorldMapSync', {
        cmd: WORLD_MAP_CMD_QUIT,
        creator_id: mapCreator(c),
        map_id: c.state.world.map_id,
        player_id: c.id,
        map_info: { players: [currentWorldPlayer(c.tables, c.state, c.id, c.now)] },
    })
}

export function mapCreator(c) {
    if (c.state.sharedTeamRun && c.state.entrust?.run?.map_id === c.state.world.map_id) {
        ensure(c.sharedTeamRuns, 'Shared scene authority is unavailable', ErrorCode.GameConfig)
        return c.sharedTeamRuns.requireScene(c).run.captain
    }
    return c.id
}
function playerStatusSync(c, cmd, forceDismount = false) {
    const w = c.state.world,
        mount = w.mount,
        move = { pos: w.pos, angle: w.angle, area_id: w.area_id, move_status: 1, timestamp: String(c.now * 1000) }
    // Status deltas must not resend the formation: that can rebuild the local
    // party and select its first hero during a mount transition.
    // SyncMyPlayerMapStatus treats a leave packet with move_status=1 as forced
    // dismount. Omit movement on the status=0 delta so the normal animation runs.
    const moving = forceDismount || (w.status ?? 0) !== 0
    const player = {
        player_id: c.id,
        status: w.status ?? 0,
        mount,
        mount_status: w.mount_status ?? 0,
        ...(moving ? { move: [move] } : {}),
        ...(moving && mount && mount !== '0' ? { mount_move: move } : {}),
    }
    const creator = mapCreator(c)
    c.push('CSProtoWorldMapSync', {
        cmd,
        creator_id: creator,
        map_id: w.map_id,
        player_id: c.id,
        notify_id: c.id,
        zone_id: 0,
        map_info: { creator_id: creator, map_id: w.map_id, exist: true, area_id: w.area_id, players: [player] },
    })
}
// SyncMyPlayerMapStatus consumes move_status=1 as a forced dismount
// when no separate 9117 leave request has completed.
function endRideBeforeSync(c) {
    const { mount, status } = c.state.world
    clearSceneMount(c.state)
    if (status !== 1) return
    playerStatusSync({ ...c, push: c.pushBefore }, 25, true)
    publishMountCooldowns(c, mount)
}
export function detachWorkerMount(c, pet) {
    pet.roulette_pos = 0
    if (c.state.world.mount === pet.guid) endRideBeforeSync(c)
}

// SettingItem_OutStuck.TryApplyOutStuck leaves the ride and restores formation
// control before RequestTransfer. An earlier leave request may still be in flight.
function restoreStuckControl(c) {
    const world = c.state.world
    if (world.status === 1) endRideBeforeSync(c)
    if (world.transform) {
        retirePlayerTransform(c.state)
        c.pushBefore('CSProtoTransformSync', { cur_tran_id: 0 })
    }
}
function transientMarkGuid(state, requested) {
    if (requested > 0) return requested
    const used = new Set((state.worldMarks ?? []).map((mark) => mark.guid))
    let guid = Number(state.worldMarkNextGuid ?? 1)
    while (used.has(guid)) {
        guid++
        ensure(guid <= 0xffffffff, 'Map mark identity exhausted')
    }
    return guid
}
function teleportFromTestMark(c, mark) {
    if (mark.notes !== '/tp') return null
    const x = Number(mark.pos_x),
        y = Number(mark.pos_y),
        z = Number(mark.pos_z)
    ensure([x, y, z].every(Number.isFinite), 'Invalid test teleport mark position')
    const height = Number(c.tables.get('game').find((row) => row.title === 'MAP_MARK_HEIGHT_DIFFERENCE')?.value ?? 4.5)
    ensure(Number.isFinite(height) && height > 0, 'Invalid map mark teleport height', ErrorCode.GameConfig)
    const guid = transientMarkGuid(c.state, mark.guid ?? 0)
    if (mark.guid) deleteWorldMarks(c.state, [mark.guid])
    c.state.world.pos = {
        x: Math.round(x * 100),
        y: Math.round((y + height) * 100),
        z: Math.round(z * 100),
    }
    c.state.world.angle = 0
    worldSync(c)
    // The response is transient too: remove a possible client-side echo of
    // the command marker immediately after the teleport sync.
    c.push('CSProtoWorldMapMarkListSync', worldMarkPayload(c.state, [guid]))
    syncBattle(c)
    return { ...mark, guid }
}
export function reconcileSceneMountState(state, tables) {
    const w = state.world
    if (w.pendingMountExit) delete w.pendingMountExit
    delete w.lastMountMetadata
    // Current scene policy still applies on reconnect. The retired
    // mountSyncVersion marker is not permission to discard valid riding.
    if (tables?.find('world_city', w.map_id)?.mountAvailable === 0) return clearSceneMount(state)
    if (tables && w.mount_status && (w.status !== 1 || !acceptsMountStatus(tables, state, w.mount_status))) {
        w.mount_status = 0
        return true
    }
    return false
}
export function worldSync(c, r = {}, cmd = WORLD_MAP_CMD_ENTER, includeMarks = true, options = {}) {
    // Retire only cultivation's player effects before CutWorld, then install
    // the destination set after its PlayerEntity is published. This also
    // reconstructs the set on reconnect and full same-scene recovery.
    clearCultAbilityElements(c)
    let abyssExit = options.abyssExit ?? null
    const leavingAbyss = !!abyssExit || (c.state.abyssRun && c.state.abyssRun.map_id !== c.state.world.map_id),
        emit = c.push,
        deferredGroups = []
    if (leavingAbyss) {
        // Only49/256 enter a SceneProxy. A real departure cannot be published
        // as a same-scene delta while the client still selects formation7.
        if (![WORLD_MAP_CMD_ENTER, 49].includes(cmd)) cmd = WORLD_MAP_CMD_ENTER
        c = {
            ...c,
            push: (name, value) => {
                if (name === 'CSProtoSyncPlayerData' && value.group_mgrs)
                    deferredGroups.push([name, structuredClone(value)])
                else emit(name, value)
            },
        }
    }
    if (expireArenaTrialTrainer(c.state)) {
        c.push('CSProtoTrialDatas', trialPayload(c.state))
        c.push('CSProtoSyncPlayerData', { heros_info: c.state.player.heros_info })
    }
    // A task/GM/home transfer may leave a dorm without using protocol 6213.
    if (c.state.home?.dormVisit && !activeDormVisit(c.tables, c.state)) delete c.state.home.dormVisit
    const restoredFormation = restoreLegacyHomeFormation(c.state),
        repairedMainHero = repairMainHeroType(c.tables, c.state)
    if (restoredFormation || repairedMainHero)
        c.push('CSProtoSyncPlayerData', {
            ...(restoredFormation ? { group_mgrs: c.state.player.group_mgrs } : {}),
            ...(repairedMainHero ? { heros_info: c.state.player.heros_info } : {}),
        })
    if (expireTaskTrialGroup(c.tables, c.state)) {
        c.push('CSProtoTrialDatas', trialPayload(c.state))
        c.push('CSProtoSyncPlayerData', {
            heros_info: c.state.player.heros_info,
            group_mgrs: c.state.player.group_mgrs,
        })
    }
    const s = c.state,
        w = s.world
    if (!s.sharedTeamRun && !options.replay && (cmd === WORLD_MAP_CMD_ENTER || cmd === 49)) {
        const story = s.storyCampaign
        const sameStory =
            story?.map_id === w.map_id &&
            s.worldCampaignClock?.story_instance === (story.instance_id ?? story.start_time)
        if (
            options.freshAttempt ||
            (options.preparedDungeonInfo && r.campaign_start) ||
            (!sameStory && c.previousMapId !== undefined && c.previousMapId !== w.map_id)
        )
            retireScenePause(c)
    }
    if ([WORLD_MAP_CMD_ENTER, 49, 19].includes(cmd)) {
        repairWorldVirtualStates(c.tables, s, w.map_id, c.now)
        // A full rebuild invalidates scene-local playable reset admissions.
        // The9410 pose-only publisher deliberately does not call worldSync.
        if (!options.replay) delete s.playableResetOrigins
        if (!options.fallRecovery) resetFallRecoveryScope(s)
        if (!options.replay) {
            delete s.mountNoFoodRuntime
            beginSceneTransition(s, c.previousMapId, c.now, cmd)
            clearWorldEventRuntime(s)
            delete s.taskRangeSignals
            delete s.taskNpcRangeReports
        }
    }
    const departedEntrust = s.entrust?.run
    if (departedEntrust && departedEntrust.map_id !== w.map_id) {
        // Teleports/GM transfers may bypass CampaignQuit. Do not leave a
        // commission manager alive after entering a different world.
        c.push('CSProtoCurMultiCampaignInfoSync', {
            dungeon_id: departedEntrust.dungeon_id,
            dungeon_scene_id: departedEntrust.map_id,
            map_id: departedEntrust.map_id,
            status: 1,
        })
        c.push('CSProtoCampaignInfoSync', {
            status: 1,
            dungeon_id: departedEntrust.dungeon_id,
            cur_scene_id: departedEntrust.map_id,
        })
        delete s.entrust.run
    }
    if (s.storyCampaign && s.storyCampaign.map_id !== w.map_id) {
        c.push('CSProtoCampaignInfoSync', { ...storyCampaignSnapshot(s, c.arena_now_ms), status: 1 })
        const reset = resetCampaignTasks(c.tables, s, s.storyCampaign)
        if (reset) {
            c.push('CSProtoTaskSync', reset)
            c.push('CSProtoTaskSync', taskSnapshot(c.tables, s))
            c.push('CSProtoPlayableSync', playableSnapshot(s))
        }
        delete s.storyCampaign
        delete s.combat
    }
    if (s.cultTrial && s.cultTrial.map_id !== w.map_id) {
        c.push('CSProtoCampaignInfoSync', { ...cultTrialSnapshot(s), status: 1 })
        const clearedManager = clearCultFormation(s)
        restoreCultArchiveDisplay(s, s.cultTrial, c.push)
        delete s.cultTrial
        delete s.combat
        c.push('CSProtoTrialDatas', trialPayload(s))
        if (clearedManager) c.push('CSProtoSyncPlayerData', { group_mgrs: [clearedManager] })
    }
    if (s.abyssRun && s.abyssRun.map_id !== w.map_id) abyssExit = clearAbyssRuntime(c)
    // A shared entry prepares every participant in one transaction before
    // publishing scene data. Capture mutable state here;resolve the shared
    // roster/encounter only when the prepared publisher actually runs.
    const publish = () => {
        resetRefreshLocks(c)
        retireDepartedEcology(c)
        c.rebornDoors?.project(c)
        let normalBorn = false
        refreshWorldEnemyRespawns(c, {
            force: true,
            publish: false,
            onBorn: () => {
                normalBorn = true
            },
        })
        refreshRandomHabitats(c, {
            initialize: true,
            sceneReset: [WORLD_MAP_CMD_ENTER, 49].includes(cmd),
            publish: false,
        })
        let bossBorn = false
        refreshWorldBossRespawns(c, {
            force: true,
            publish: false,
            onBorn: () => {
                bossBorn = true
            },
        })
        const cultivationExtra = cultActivityAttrExtra(s)
        c.push('CSProtoWorldMapPointSync', { u32s: readDraftField(w, 'points') })
        if (includeMarks)
            c.push('CSProtoWorldMapMarkListSync', { ...worldMarkPayload(s), ...c.rebornDoors?.snapshot(s) })
        if (s.sharedTeamRun && s.entrust?.run?.map_id === w.map_id) {
            ensure(c.sharedTeamRuns, 'Shared encounter authority is unavailable', ErrorCode.GameConfig)
            c.sharedTeamRuns.ensureEncounter(c, { states: c.sharedTeamStates })
        }
        const shared =
            s.sharedTeamRun && s.entrust?.run?.map_id === w.map_id
                ? c.sharedTeamRuns?.worldActors(c, { states: c.sharedTeamStates })
                : null
        ensure(
            !s.sharedTeamRun || s.entrust?.run?.map_id !== w.map_id || shared,
            'Shared scene reconstruction authority is unavailable',
            ErrorCode.GameConfig,
        )
        const creator = shared?.creator_id ?? c.id
        if (prepareWeeklyRareKibo(c, { publish: false })) normalBorn = true
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) prepareMassKiboScene(c)
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) {
            prepareStaticWildBirths(c)
            if (!shared) ensureMapEggs(c)
        }
        const ownObjects = entrustCorpseSnapshot(s, savedWorldObjectSnapshot(c.tables, s, w.map_id))
        // CheckHeroData06029d39 caches by actual GUID before map actors are built;
        // it only updates the owned config map for this receiver's own player ID.
        if (shared) c.push('CSProtoHeroAttrInfoSync', shared.attributes)
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) prepareHeroGradeScene(c)
        // PlayableStore replaces its map-local completion cache on all_sync.
        // Match login ordering: publish the destination before CutWorld builds
        // its playable units, including deferred shared-scene publication.
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) c.push('CSProtoPlayableSync', playableSnapshot(s))
        if (cmd === WORLD_MAP_CMD_ENTER && !s.sharedTeamRun) c.push('SCProtoWorldHatredSync', worldHatredSnapshot(s))
        c.push('CSProtoWorldMapSync', {
            cmd,
            creator_id: creator,
            map_id: w.map_id,
            player_id: c.id,
            notify_id: c.id,
            zone_id: 0,
            ...([WORLD_MAP_CMD_ENTER, 49].includes(cmd) && { ecology_lock_scope_id: startSceneEcology(c) }),
            boss_refresh_infos: worldBossDailySnapshot(c.tables, s, w.map_id, c.now),
            ...(cultivationExtra ? { extra_data: cultivationExtra } : {}),
            ...transferPresentation(r.client_trans_data ?? 0, r.client_trans_pictures),
            map_info: {
                creator_id: creator,
                map_id: w.map_id,
                exist: true,
                area_id: w.area_id,
                ...(s.abyssRun?.map_id === w.map_id ? { map_ele: abyssHeroMapElements(c.tables, s.abyssRun) } : {}),
                ...(r.campaign_start ? { campaign_start: r.campaign_start } : {}),
                objs: shared ? c.sharedTeamRuns.encounterObjects(c, ownObjects) : ownObjects,
                players: shared?.players ?? [currentWorldPlayer(c.tables, s, c.id, c.now)],
            },
        })
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) publishMassKiboScene(c)
        if (shared) c.push('CSProtoObjBattleInfoSync', shared.battle)
        if (!s.sharedTeamRun && s.worldHabitatRuntime?.map_id === w.map_id)
            c.push('CSProtoDayWeatherSync', { weather: w.weather ?? 0 })
        if (!c.combatSnapshotsHandled) pushSceneMode(c)
        // 11055 selects the map's rules. 9142 independently restores client
        // damage reports. Type 12 also serves shared runs, so use the
        // admitted solo instance (captured before disposal for a return).
        if (cmd === WORLD_MAP_CMD_ENTER && !s.sharedTeamRun) {
            const city = c.tables.find('world_city', w.map_id)
            const from = c.tables.find('world_city', c.previousMapId)
            if (
                [2, 27, 29].includes(city?.type) ||
                (city?.type === 12 && soloDungeonMember(s)) ||
                (city?.type === 1 && (options.soloDungeonExit || [2, 27, 29].includes(from?.type)))
            )
                c.push('SCProtoServerDamageModeSync', { is_server_damage: false })
        }
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) {
            publishSceneEcology({ ...c, pushBefore: c.push })
            publishWorldCampaignClock(c)
        }
        if (!c.combatSnapshotsHandled || bossBorn || normalBorn) {
            // 9103 can discard the client's nonbattle EntitySyncBlock cache.
            // Restore destination state after that packet, in the same stream.
            const ready = { ...c, pushBefore: c.push }
            if (shared) c.push('CSProtoObjBattleInfoSync', c.sharedTeamRuns.encounterBattleInfo(c))
            else {
                publishCombatEnemyActivations(ready)
                replayCombatEnemyTerminals(ready)
            }
        }
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd)) c.push('CSProtoWorldCheckpointSync', checkpointSnapshot(s))
        // CutWorld creates the destination SceneProxy synchronously before its
        // loading flow. Retain the dungeon AOI/preload protocol on reconnect;
        // the entrust handler assigns the active group's control separately.
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd) && s.entrust?.run?.map_id === w.map_id) {
            const single = c.tables.find('world_city', w.map_id)?.type === 2
            if (s.sharedTeamRun) pushSceneMode(c)
            // Recovery may need to restore the destination manager. Fresh
            // admission already primed it before CutWorld; another9505 here
            // dispatches1020 and opens battle HUD before LoadPlayer completes.
            if (single) {
                if (!options.preparedDungeonInfo) c.push('CSProtoCampaignInfoSync', campaignSnapshot(s.entrust.run))
                if (s.entrust.run.battle_complete)
                    c.push('CSProtoStaminaBoxSync', entrustChestSnapshot(c.tables, s, c.now))
            }
        }
        if (
            [WORLD_MAP_CMD_ENTER, 49].includes(cmd) &&
            s.storyCampaign?.map_id === w.map_id &&
            !options.preparedDungeonInfo
        )
            c.push('CSProtoCampaignInfoSync', storyCampaignSnapshot(s, c.arena_now_ms))
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd) && s.cultTrial?.map_id === w.map_id && !options.preparedDungeonInfo)
            c.push('CSProtoCampaignInfoSync', cultTrialSnapshot(s, { entering: true }))
        if ([WORLD_MAP_CMD_ENTER, 49].includes(cmd) && s.abyssRun?.map_id === w.map_id) pushSceneMode(c)
        if (leavingAbyss) {
            ensure(abyssExit, 'Abyss departure synchronization plan is missing', ErrorCode.GameConfig)
            for (const [name, value] of deferredGroups) {
                // Early home/trial repair snapshots may still include the live
                // copied group. Never restore those retired actors after CutWorld.
                value.group_mgrs = value.group_mgrs.map((manager) =>
                    manager.type === 7 ? structuredClone(abyssExit.restoredManager) : manager,
                )
                emit(name, value)
            }
            publishAbyssExit({ ...c, push: emit }, abyssExit)
        }
        syncCultAbilityElements({ ...c, pushBefore: c.push })
    }
    if (options.deferPublish) return publish
    publish()
}
export function rememberMap(c, destination) {
    const w = c.state.world
    if (w.map_id === destination) return
    c.rebornDoors?.depart(c, destination)
    invalidateMedicineContext(c.state, 'world-departure', c.now)
    // photoManager.photoSwitchScene saves the entrance only on the first
    // backdrop. Cycling through backgrounds must not evict that position.
    if (isPhotoScene(c, destination) && isPhotoScene(c, w.map_id)) return
    const history = (c.state.worldHistory ??= [])
    // Dorm visits own their home return_position; they are not exploration
    // return destinations, even when a generic home/GM transfer leaves them.
    if (!isDormScene(c.tables, w.map_id))
        history.push({ map_id: w.map_id, point_id: w.point_id, area_id: w.area_id, pos: { ...w.pos }, angle: w.angle })
    if (history.length > 8) history.shift()
}

function isPhotoScene(c, map) {
    return c.tables.find('world_city', map)?.type === 20
}

// worldSync may change the active formation or initialize a new encounter.
// Restore the surviving permanent members only after that work has finished.
export function syncTransferredParty(c, request, party, cmd = WORLD_MAP_CMD_ENTER) {
    worldSync(c, request, cmd)
    restoreDungeonParty(c, party)
    syncBattle(c)
}

function changeDisplayScene(c, position, request) {
    const party = detachSceneParty(c)
    Object.assign(c.state.world, position)
    syncTransferredParty(c, request, party)
}

export function changeHomeScene(c, position, request) {
    changeDisplayScene({ ...c, push: c.pushBefore }, position, request)
}

// Type 29 uses the permanent roster. Its combat runtime is disposable, but
// the next examination must still see the original party's vitals.
function changeCultPresentationMap(c, position, request) {
    const party = snapshotDungeonParty(c)
    if (request) {
        publishDungeonMapQuit({ ...c, push: c.pushBefore })
        rememberMap(c, position.map_id)
    }
    delete c.state.combat
    Object.assign(c.state.world, position)
    const publish = worldSync(c, request, WORLD_MAP_CMD_ENTER, true, { deferPublish: true })
    restoreDungeonParty(c, party)
    syncDungeonReturnBattle(c, publish)
}

export function registerWorld(on) {
    registerExplorationRewards(on)
    registerAstraxiom(on)
    on('QuitPhotoGraphScene', (c) => {
        // LeaveScenario sends 9811 without a callback. SceneService only calls
        // EnterScene/CutWorld for cmd 49/256; a bare ACK cannot dismiss the UI.
        const type = c.tables.find('world_city', c.state.world.map_id)?.type
        if (![20, 29].includes(type)) return {} // already returned / local photo UI
        ensure(
            !c.state.entrust?.run && !c.state.multiCampaign && !c.state.storyCampaign,
            'Quit the active dungeon before leaving this presentation scene',
        )
        const previous = takePresentationReturn(c.tables, c.state)
        if (type === 29) {
            changeCultPresentationMap({ ...c, push: c.pushBefore }, previous)
            return {}
        }
        changeDisplayScene({ ...c, push: c.pushBefore }, previous)
        // The cultivation run stays resumable. Actual trial exit (type27)
        // requires its own instance settlement, not this presentation return.
        return {}
    })
    on('WorldMapExtraStatus', (c, r) => {
        const status = r.status ?? 0
        ensure(Number.isInteger(status) && status >= 0 && status < 6, 'Invalid extra player status')
        const arg = u64(r.arg)
        // 9119 acknowledges temporary modes such as SIGHTSEE. The client owns
        // its temporary mount; echoing 9117/WMCT_PLAYER_STATUS here would rebuild it.
        c.setExtraStatus({ status, arg, time: c.now })
        return {}
    })
    on('WorldMapActiveBehavior', (c, r) => {
        if (r.type === 1) {
            const recovery = recoverFallPosition(c)
            resetPlayerBattleRelations(c)
            worldSync(c, {}, 19, false, { fallRecovery: true, replay: recovery.duplicate })
            return {}
        }
        ensure(r.type === 3, 'Active behavior type is not implemented', ErrorCode.InvalidProtoID)
        recoverFormationHp(c)
        return {}
    })
    on('EnterWorldMap', (c, r) => {
        const presentation = cultPresentationEntry(c, r)
        if (presentation) {
            if (presentation.returningTrial) return exitCultTrial(c)
            if (c.state.world.map_id !== presentation.position.map_id) {
                changeCultPresentationMap(c, presentation.position, r)
                return {}
            }
            Object.assign(c.state.world, presentation.position)
            worldSync(c, r)
            syncBattle(c)
            return {}
        }
        const w = c.state.world,
            taskPoint = validateTaskTransfer(c.tables, c.state, r)
        c.rebornDoors?.transfer(c, r, taskPoint)
        if (c.state.pendingTaskScene && !taskPoint && (!(r.point_id > 0) || r.reconnect)) {
            r = { ...r, map_id: w.map_id, point_id: 0 }
        }
        delete c.state.pendingTaskScene
        let party
        if ((r.map_id && r.map_id !== w.map_id) || r.point_id > 0) {
            const p =
                taskPoint ??
                (r.point_id > 0 ? c.tables.find('world_borthpos', r.point_id) : sceneEntryPoint(c.tables, r.map_id))
            ensure(p && (!r.map_id || p.cityId === r.map_id), 'Invalid map/point')
            const mapChanged = w.map_id !== p.cityId
            rememberMap(c, p.cityId)
            if (mapChanged) party = detachSceneParty(c)
            Object.assign(w, c.tables.position(p))
            if (taskPoint && preserveCampaignTaskTransfer(c.tables, c.state, r, taskPoint)) {
                ensureStoryCampaignScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
                c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
            }
        }
        const homeMapId = Number(c.tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        if (w.map_id === homeMapId) {
            const area = c.tables.get('world_area').find((row) => row.sceneId === homeMapId)
            ensure(area, 'Missing home world area', ErrorCode.GameConfig)
            if (w.area_id !== area.id && c.state.combat) party = detachSceneParty(c)
            w.area_id = area.id
        }
        syncTransferredParty(c, r, party)
        return {}
    })
    on('WorldPoint', (c, r) => {
        const run = c.state.cultTrial
        if (run?.map_id === c.state.world.map_id && (!r.point_id || r.point_id === run.return_world.point_id)) {
            if (
                !run.return_world.point_id &&
                cultPresentationEntry(c, { map_id: run.return_world.map_id, point_id: 0 })?.returningTrial
            )
                return exitCultTrial(c)
            const destination = c.tables.find('world_borthpos', run.return_world.point_id)
            ensure(
                destination?.cityId === run.return_world.map_id,
                'Invalid cultivation return point',
                ErrorCode.GameConfig,
            )
            return exitCultTrial(c)
        }
        if (!r.point_id && c.tables.find('world_city', c.state.world.map_id)?.type === 29) {
            const completed = c.activityCatalog.rows
                .filter((row) => row.type === 60)
                .some((row) => {
                    const g = c.state.activities?.[row.id]?.growup
                    return g?.cur_stage === 4 && g.cur_growup_trail_stage === 4
                })
            if (completed) {
                changeCultPresentationMap({ ...c, push: c.pushBefore }, takePresentationReturn(c.tables, c.state))
                return {}
            }
            const returned = c.activityCatalog.rows
                    .filter((row) => row.type === 60)
                    .some((row) => {
                        const g = c.state.activities?.[row.id]?.growup
                        return (
                            g?.cur_starting_id > 0 &&
                            Object.keys(c.state.acceptedCultTrials ?? {}).some((key) => key.startsWith(g.guid + ':'))
                        )
                    }),
                point = c.tables.find('world_borthpos', c.state.world.point_id)
            // Compatibility for the previous server's premature exit: the
            // account is already back in its verified cultivation scene.
            if (returned && point?.cityId === c.state.world.map_id) return {}
        }
        const p = c.tables.find('world_borthpos', r.point_id)
        ensure(p, 'World point configuration is missing', ErrorCode.GameConfig)
        const recovery = currentCampaignTaskRecoveryPoint(c.tables, c.state, p, r)
        ensure(
            recovery ||
                c.state.world.points.includes(p.id) ||
                currentStuckTransfer(c.tables, c.state, p, r) ||
                currentDefaultTransferPoint(c.tables, c.state, p) ||
                currentTaskTransferPoint(c.tables, c.state, p) ||
                currentPlayableTransferPoint(c.tables, c.state, p, r) ||
                currentCampaignTaskTransferPoint(c.tables, c.state, p) ||
                currentAbyssEntranceTransferPoint(c.tables, c.state, p) ||
                currentBigMapTransfer(c.tables, c.state, p, r) ||
                currentWorldInteractionTransferPoint(c, p, r),
            'Point is not unlocked',
            ErrorCode.PointInvalid,
        )
        const sameScene = c.state.world.map_id === p.cityId
        rememberMap(c, p.cityId)
        const party = !sameScene && !c.state.sharedTeamRun ? detachSceneParty(c) : undefined
        Object.assign(c.state.world, c.tables.position(p))
        if (!sameScene && recovery) {
            ensure(
                preserveCampaignTaskTransfer(c.tables, c.state, recovery, p, { recovery: true }),
                'Recovery lost its campaign context',
                ErrorCode.EntrustMapInvalid,
            )
            ensureStoryCampaignScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
            c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
        }
        if (sameScene && !c.state.sharedTeamRun) {
            if (isStuckRequest(r)) restoreStuckControl(c)
            // Current open-world cutscene transfers (presentation 2) publish
            // whole degrees in centidegrees. The next movement supplies the
            // real subarea; the starter area's ID is not a destination.
            if (r.client_trans_data === 2 && c.tables.find('world_city', p.cityId)?.type === 1) {
                c.state.world.angle = Math.trunc(c.state.world.angle / 100) * 100
                c.state.world.area_id = 0
            }
            delete c.state.mountNoFoodRuntime
            resetFallRecoveryScope(c.state)
            c.pushWorldPosition(worldPositionPayload(c, r.client_trans_data ?? 0, r.client_trans_pictures))
            return {}
        }
        // Current SceneService.OnPlayerRefresh060287e2 ignores19 for another
        // map. Every admitted cross-scene point needs the normal entry path.
        syncTransferredParty(c, r, party, sameScene ? 19 : WORLD_MAP_CMD_ENTER)
        return {}
    })
    on('WorldQuitHome', (c) => {
        const homeMapId = Number(c.tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        ensure(Number.isInteger(homeMapId) && homeMapId > 0, 'Missing home map id', ErrorCode.GameConfig)
        const isHomeScene = (mapId) => mapId === homeMapId || c.tables.find('world_city', mapId)?.playModule === 'Home'
        if (!isHomeScene(c.state.world.map_id)) return {}

        const history = c.state.worldHistory ?? []
        let previous
        while (history.length) {
            const candidate = history.pop(),
                city = c.tables.find('world_city', candidate.map_id)
            // Task transfers add home and performance scenes to the same stack.
            // A home exit must not re-enter one of those intermediate scenes.
            if (!city || isHomeScene(candidate.map_id) || isDormScene(c.tables, candidate.map_id) || city.type === 28)
                continue
            if (!c.tables.get('world_borthpos').some((point) => point.cityId === candidate.map_id)) continue
            previous = candidate
            break
        }
        if (!previous) {
            const fallback = c.tables.find('world_borthpos', 10045)
            ensure(fallback, 'Missing exploration return point', ErrorCode.GameConfig)
            previous = c.tables.position(fallback)
        }
        delete c.state.pendingTaskScene
        changeHomeScene(c, previous)
        return {}
    })
    on('WorldPointAck', (c) => {
        endSceneTransition(c.state, 19)
        c.state.world.last_point_ack = { map_id: c.state.world.map_id, point_id: c.state.world.point_id, time: c.now }
    })
    // MapStore.SyncMarkInfos merges marks and discoveries by identity.
    // Login and scene entry still publish the full snapshot.
    on('WorldObjDiscovery', (c, r) => {
        const result = recordWorldDiscovery(c.tables, c.state, r.u32s)
        if (result.changed) c.push('CSProtoWorldMapMarkListSync', { objs: result.added })
        return { u32s: result.ids }
    })
    on('WorldMapMarkAdd', (c, r) => {
        const testTeleport = teleportFromTestMark(c, r)
        if (testTeleport) return testTeleport
        const mark = addWorldMark(c.state, r, c.tables)
        c.push('CSProtoWorldMapMarkListSync', { marks: [mark] })
        return mark
    })
    on('WorldMapMarkDel', (c, r) => {
        const deleted = deleteWorldMarks(c.state, r.guids ?? [])
        if (deleted.length)
            c.push('CSProtoWorldMapMarkListSync', { del_mark_list: deleted, trace: c.state.worldMarkTrace ?? 0 })
        return {}
    })
    on('WorldMapTracePointSet', (c, r) => {
        const trace = setWorldMarkTrace(c.state, r.u32 ?? 0)
        c.push('CSProtoWorldMapMarkListSync', { trace })
        return {}
    })
    on('WorldMapMarkUpdate', (c, r) => {
        const infos = updateWorldMarks(c.state, r.infos ?? [])
        if (infos.length) c.push('CSProtoWorldMapMarkListSync', { marks: infos })
        return { infos }
    })
    on('WorldMapPlayerRevive', (c) => {
        const heroes = [...(c.state.player.heros_info.heros ?? []), ...(c.state.trialGroup?.heroes ?? [])],
            seen = new Set()
        for (const hero of heroes) {
            if (seen.has(hero.guid)) continue
            seen.add(hero.guid)
            const battle = c.state.player.heros_info.battle_infos.find((info) => info.hero_id === hero.guid)
            if (!battle) continue
            const max = heroBattleLimits(heroModules(c.tables, c.state, hero))
            Object.assign(battle, { hp: max.hp, sp: max.sp, alive_state: 0 })
            observeAcceptedHeroVitals(c.state, hero.guid, battle, 'accepted-9118-revival', c.now)
        }
        // Current ReviveComponent0602a058 collects reason2 heroes only while
        // waiting for9118 (status4). Its ACK0602a057 consumes that list before
        // entering the revive procedure. Ordinary post-ACK reason1 updates
        // heal the cache but skip client entry into phase5.
        syncBattle({ ...c, push: c.pushBefore }, { heroSyncReason: 2 })
        return {}
    })
    on('WorldMapReturnLast', (c) => {
        const photo = isPhotoScene(c, c.state.world.map_id)
        const history = c.state.worldHistory
        let previous = history?.pop()
        // Older visits recorded every backdrop, including other photo rooms.
        while (photo && previous && isPhotoScene(c, previous.map_id)) previous = history.pop()
        const fallback = previous ? null : c.tables.find('world_borthpos', 10045)
        ensure(previous || fallback, 'No return destination')
        const target = previous ?? c.tables.position(fallback)
        ensure(
            c.tables.get('world_borthpos').some((p) => p.cityId === target.map_id),
            'Return map unavailable',
        )
        const party = target.map_id !== c.state.world.map_id && !c.state.sharedTeamRun ? detachSceneParty(c) : undefined
        Object.assign(c.state.world, target)
        syncTransferredParty(c, {}, party)
        return {}
    })
    on(
        'StateUpdate',
        (c, r) => {
            const m = r.move_msg
            // Native hero/pet attribute watchers are registered only after their
            // awaited entity/system initialization. Consume queued recovery once.
            const ready = pendingChargeActors(c.state, r)
            if (ready) publishReadyChargeCooldowns(c, ready)
            if (!m) return
            const w = c.state.world
            if (m.map_id !== w.map_id && isPreviousSceneMovement(c.state, m.map_id)) return
            ensure(m.map_id === w.map_id, 'Wrong map')
            const g = readGroup(c.state),
                trainer =
                    c.state.combat?.npcDuel?.map_id === w.map_id ? c.state.combat.npcDuel.trainer_guid : undefined,
                transform = trainer ? null : currentPlayerTransform(c.tables, c.state),
                activeControl = transform?.guid ?? trainer ?? g.control,
                activeMount = !transform && w.status === 1 ? w.mount : null,
                mounted = activeMount && activeMount !== '0'
            ensure((m.move ?? []).length <= 256, 'Too many movement records')
            let controlMove, mountMove
            for (const item of m.move ?? []) {
                if (recordNpcArenaMovement(c, item)) continue
                // Current06029c4c accepts only the active form UUID while its
                // main-control type is KiBoTransform; hidden hero samples are old.
                if (item.uuid !== activeControl && (!mounted || item.uuid !== activeMount)) continue
                const i = item.info
                ensure(i?.pos, 'Missing movement position')
                const pos = Object.fromEntries(['x', 'y', 'z'].map((k) => [k, i.pos[k] ?? 0]))
                ensure(
                    Object.values(pos).every((v) => Number.isInteger(v) && Math.abs(v) < 100000000),
                    'Invalid coordinates',
                )
                const confirmed = { uuid: item.uuid, info: { ...i, pos, angle: i.angle ?? 0 } }
                if (mounted && item.uuid === activeMount) mountMove = latestActorMove(mountMove, confirmed)
                else controlMove = latestActorMove(controlMove, confirmed)
            }
            const confirmed = mountMove ?? controlMove
            if (!confirmed) return
            // MoveNetwork sends and consumes degrees in 11073/11074. Scene
            // transfers and re-entry divide the saved heading by 100. Leave
            // noncanonical legacy values outside the degree range untouched.
            const angle = confirmed.info.angle
            const sceneAngle = angle <= 360 ? angle * 100 : angle
            if (!acceptFallRecoveryMovement(c, confirmed, sceneAngle)) return
            endSceneTransition(c.state)
            w.pos = confirmed.info.pos
            w.angle = sceneAngle
            if (confirmed.info.area_id !== undefined) w.area_id = confirmed.info.area_id
            requestStateWrite(c.state, 'world.pos')
            requestStateWrite(c.state, 'world.angle')
            if (confirmed.info.area_id !== undefined) requestStateWrite(c.state, 'world.area_id')
            pruneWorldEventRuntime(c)
            if (confirmed === controlMove && !mounted && !trainer && !transform)
                reconcileTaskRangeSignals(c, confirmed.info.pos)
            c.push('CSProtoStateUpdateBC', { move_msg: { map_id: m.map_id, move: [confirmed] } })
        },
        { kernel: 'movement' },
    )
    on('DayWeatherSync', (c, r) => {
        ensure(r.weather > 0, 'Invalid weather')
        c.state.world.weather = r.weather
        refreshRandomHabitats(c)
        return { weather: r.weather }
    })
    on('WorldMapPlayerMountStatus', (c, r) => {
        ensure(Number.isInteger(r.u32) && r.u32 >= 0 && r.u32 < 7, 'Invalid mount status', ErrorCode.FailMountStatus)
        const w = c.state.world,
            mounted = w.status === 1 && w.mount && w.mount !== '0',
            previous = w.mount_status ?? 0
        // 9116 has no mount GUID. An old flight report can arrive after a
        // switch to a land mount. Acknowledge it without changing the new ride.
        if (mounted && r.u32 && r.u32 !== previous && !acceptsMountStatus(c.tables, c.state, r.u32)) return {}
        // A report can arrive after a successful leave. It must not restore
        // FLY/GLIDE on foot or leak that old movement mode into the next ride.
        w.mount_status = mounted ? r.u32 : 0
        // ReqChangeMountStatus waits for mapData to receive the new movement
        // state. Keep the same mount identity and publish only real changes;
        // repeating unchanged reports can re-enter mount setup unnecessarily.
        if (mounted && w.mount_status !== previous) playerStatusSync({ ...c, push: c.pushBefore }, 17)
        return {}
    })
    on('WorldMapPlayerStatus', (c, r) => {
        ensure(
            Number.isInteger(r.status) && r.status >= 0 && r.status < 6,
            'Invalid player status',
            ErrorCode.FailPlayerStatus,
        )
        const w = c.state.world,
            arg = String(r.arg ?? '0'),
            previousMount = w.mount,
            wasMounted = w.status === 1 || (previousMount && previousMount !== '0') || !!w.mount_status,
            leavingMount = r.status !== 1 && wasMounted
        delete w.lastMountMetadata // Retire the withdrawn client-identity compatibility state.
        let entering = false
        if (r.status === 1) {
            delete w.pendingMountExit
            const { mount, vehicle } = ownedMount(c.tables, c.state, arg)
            const scene = c.tables.find('world_city', w.map_id)
            ensure(scene, 'Mount scene configuration is missing', ErrorCode.NoWorldCityConf)
            ensure(
                Number.isInteger(scene.mountAvailable) && scene.mountAvailable >= 0,
                'Invalid scene mount availability',
                ErrorCode.GameConfig,
            )
            ensure(scene.mountAvailable > 0, 'Scene cannot mount', ErrorCode.SceneCantMount)
            entering = w.status !== 1 || previousMount !== mount.guid
            if (entering) requirePlayableRide(c, mount)
            // A repeated 9117 for this live ride must not erase the movement
            // mode already accepted by 9116 or restart the actor's cooldowns.
            const recorded = r.doRecord && recordMountChoice(c.tables, c.state, mount)
            const selectionChanged = c.state.mountRideId !== mount.guid || recorded
            c.state.mountRideId = mount.guid
            if (!entering && isCurrentMountAction(c, mount.guid)) {
                if (selectionChanged) c.pushBefore('CSProtoRideMountInfo', mountSelection(c.state))
                return {}
            }
            beginMountActionLifecycle(c, mount)
            syncGroupControl(c)
            w.mount = mount.guid
            if (!vehicle && entering) {
                publishMountSpeed(c, mount)
                publishMountCooldowns(c, mount.guid)
            }
            // DEFAULT until this ride's client reports its movement mode.
            if (entering) w.mount_status = 0
        } else {
            endMountActionLifecycle(c.state, w.map_id, c)
            w.mount = '0'
            w.mount_status = 0
        }
        w.status = r.status
        w.status_arg = arg
        w.mountSyncVersion = 1
        // Both ride/leave success callbacks advance the local mount lifecycle.
        // Publish entry and exit state before ACK, and explicitly clear the
        // client's MountId even if scene cleanup already cleared our field.
        const syncBefore = r.status === 1 || r.status === 0 || leavingMount
        const statusContext = syncBefore ? { ...c, push: c.pushBefore } : c
        if (entering || (syncBefore && r.status !== 1)) playerStatusSync(statusContext, 17)
        playerStatusSync(statusContext, 25)
        if (previousMount !== w.mount) publishMountCooldowns(c, previousMount)
        // The mount store must see even a fresh re-entry onto the same
        // selected pet before completing the client's ride callback.
        if (r.status === 1) c.pushBefore('CSProtoRideMountInfo', mountSelection(c.state))
        return {}
    })
    on('WorldMapPlayerPlayerAction', (c, r) => {
        ensure([1, 2, 3].includes(r.action), 'Invalid mount action', ErrorCode.InvalidArgument)
        const w = c.state.world
        if (isExitedMountAction(c)) return {}
        ensure(w.status === 1 && w.mount && w.mount !== '0', 'Player is not mounted', ErrorCode.PlayerNotInMountType)
        const { mount } = ownedMount(c.tables, c.state, w.mount)
        settleMountActionSatiety(c, mount, r.action)
        w.last_mount_action = { action: r.action, time: c.now }
        return {}
    })
}
