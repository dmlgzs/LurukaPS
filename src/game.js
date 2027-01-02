import { bonusAwardsDue, grantOwedBonusAwards } from './achievement-bonus-awards.js'
import { grantLoginGifts, loginGiftsDue } from './activity-login-gift.js'
import { registerHomeMonument } from './home-monument.js'
import { homeHallDue, homeHallSnapshot, refreshHomeHall, registerHomeHall } from './home-hall.js'
import { jiyiDue, jiyiSnapshot, refreshJiyi } from './jiyi-pavillion.js'
import { registerJiyiPavillion } from './handlers/jiyi-pavillion.js'
import { massKiboDue, massKiboSnapshot, refreshMassKibo } from './mass-kibo.js'
import { restartUnprogressedPlayables } from './playable-enemy-attempts.js'
import { repairWorldVirtualStates } from './world-virtual-state.js'
import { isDeepStrictEqual } from 'node:util'
import { addedRows, bagDelta, removedIds } from './roster-delta.js'
import { soloMemberBefore, publishSoloMemberChange, soloDungeonMember } from './current-map-attributes.js'
import { pendingChargeActors } from './hero-cooldowns.js'
import { copyData, freezeData, sameData, equalData } from './plain-data.js'
import { markBorrowedState } from './borrowed-state.js'
import { BattleResident } from './battle-resident.js'
import { RequestKernel } from './request-kernel.js'
import { RequestProjections, publishRequestProjections, retainRequestObservation } from './request-projections.js'
import { tryEquipmentCommand } from './equipment-command.js'
import { creationRequestNames, presenceRequestNames, trySceneCommand } from './scene-command.js'
import { forkWorldObjects } from './world-object-draft.js'
import { refreshRandomHabitats } from './world-random-habitats.js'
import { refreshWorldEnemyRespawns } from './world-enemy-respawn.js'
import { prepareWeeklyRareKibo, weeklyRareDue } from './world-weekly-rare-kibo.js'
import { worldEnemyRespawnDue } from './world-enemy-respawn-state.js'
import { deserialize, serialize } from 'node:v8'
import { syncClientMenuAvailability } from './client-menu-availability.js'
import { redPointSnapshot } from './red-point-state.js'
import {
    enterHeroFoodSession,
    acceptHeroFoodPause,
    settleHeroFood,
    heroFoodDue,
    replayHeroFood,
    leaveHeroFoodSession,
    hasActiveHeroFood,
} from './hero-food.js'
import { observeMountNoFood, mountNoFoodDue } from './mount-no-food-progress.js'
import { homeEmptyWorkDue } from './home-empty-work-progress.js'
import { mountActionPersistence } from './mount-action-persistence.js'
import { createRebornDoorRuntime } from './reborn-door-runtime.js'
import {
    combatEnergyDue,
    nextCombatEnergyAt,
    tickCombatRecovery,
    resetCombatEnergyClock,
    forkCombatEnergyState,
} from './combat-energy.js'
import { friendlyPetLifeDue, settleFriendlyPetLife, takeCapturedPetVitals } from './friendly-pet-life.js'
import { heroView, petView, petByGuid, editedPetProfiles, hasPetDraft } from './roster-draft.js'
import { homeTotemAttributes } from './home-totem.js'
import { advanceBulletSourceScope } from './bullet-source-scope.js'
import { materialCampaignClockSnapshot, soloTimeoutDue, expireSoloCampaign } from './material-campaign-clock.js'
import { storyWaveTimeoutDue, expireStoryWaves } from './story-wave-timeout.js'
import { crisisRevision, crisisDungeonSnapshot } from './crisis-dungeons.js'
import { preparePerennialCrops, perennialWaterDue, refreshPerennialWater } from './perennial-crops.js'
import { prepareDnaTrees, dnaTreesDue, refreshDnaTrees, dnaTreePersistence } from './dna-fruit-trees.js'
import { prepareFruitTreeStars, refreshPendingFruitTreeStars } from './fruit-tree-star-runtime.js'
import { recoverSupersededStoryCampaign } from './story-campaign-source-recovery.js'
import { restoreWorldTimeProjection } from './world-time.js'
import { playerDataWire } from './player-data-wire.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { recoverOrphanCultPresentation } from './cult-presentation-recovery.js'
import { repairEmptyCampaignRuntime } from './campaign-runtime.js'
import { serverBreakDue, tickServerBreaks } from './combat-break.js'
import { forkCombatJournal, combatHeader, carryDamageJournal } from './damage-journal.js'
import {
    registerDraftView,
    readDraftBranch,
    readBag,
    forkAchievementSources,
    markAchievementSource,
    achievementSourcesDue,
} from './dirty-rows.js'
import { rebaseHistoricalWorldObjects } from './saved-world-objects.js'
import { readDraftField } from './query-draft.js'
import { worldDailyCollectionsDue, refreshWorldDailyCollections } from './world-daily-collections.js'
import { publishWorldBossDaily } from './world-boss-daily.js'
import { refreshWorldBossRespawns } from './world-boss-respawn.js'
import { worldBossRespawnDue } from './world-boss-respawn-state.js'
import { registerTeamV2, TeamV2Reason } from './team-v2.js'
import { withGmBattleSession } from './gm-session-battle.js'
import { reconcilePetChoiceReceiptGroup } from './pet-choice-receipt-group.js'
import { prepareStarterPetChoice } from './starter-pet-choice.js'
import { sceneAudienceMetadata } from './scene-routing.js'
import { SystemUnlocks, systemUnlockPersistence, systemUnlockPlayerPacket } from './system-unlocks.js'
import { bootstrapHomeWishlistIdentity } from './home-wishlist.js'
import { currentMapMember } from './current-map-member.js'
import {
    medicineCooldownPayload,
    medicineDeliveryPayload,
    reconcileMedicine,
    medicineDue,
    syncMedicineExpiry,
    syncMedicineDelivery,
} from './medicine.js'
import {
    medicineCleanupPayload,
    takeMedicineCleanupPayload,
    personalBuffFrames,
    preparePersonalBuffPacket,
    validateMedicineLedger,
} from './medicine-state.js'
import { pushPermanent } from './growup-permanent.js'
import { publishGrowupCredit } from './growup-finance.js'
import { publishGrowupShop } from './growup-shop.js'
import { growupArchiveSnapshot } from './growup-archive.js'
import { battlePassPeriod, notifyBattlePassTasks, notifyCombatBattlePass } from './battle-pass-tasks.js'
import { registerBattlePass } from './handlers/battle-pass.js'
import { withPetAcquisitionRequest } from './pet-acquisition-context.js'
import { captureHandbookUpdates, settlePetHandbookReports, takePetHandbookReports } from './pet-handbook-report.js'
import { battlePassSnapshot } from './battle-pass.js'
import {
    withCurrencySpendingRequest,
    invokeResourceHandler,
    bindCurrencySpendingContext,
    setCurrencySpendingRequest,
} from './currency-spending-context.js'
import { registerMaterialStoryVoting } from './handlers/material-story-voting.js'
import { registerMaterialStory } from './handlers/multiple-material-story.js'
import { registerGeneFruit } from './handlers/pet-gene-fruit.js'
import { registerPetMutations } from './handlers/pet-mutation.js'
import { createMutationSourceRuntime } from './pet-mutation-source.js'
import { mutationPolicy } from './pet-mutation-policy.js'
import { registerPetStarSoul } from './handlers/pet-star-soul.js'
import { registerPetPotentialTraining } from './handlers/pet-potential-training.js'
import { registerPetBoxOrder } from './pet-box-order.js'
import {
    registerEscBackground,
    prepareEscBackground,
    notifyEscBackground,
    escBackgroundUnlockSnapshot,
    escBackgroundSnapshots,
} from './esc-background.js'
import { registerSocialWheel, prepareSocialWheel, notifySocialWheel, socialWheelSnapshot } from './social-wheel.js'
import { ErrorCode } from './error-codes.js'
import { protocolHandlerEntry } from './protocol-registration.js'
import { registerDownloadStartCompatibility } from './handlers/download-start.js'
import { registerFriends } from './handlers/friends.js'
import { registerFriendRemarks } from './handlers/friend-remarks.js'
import { registerPlayerReports } from './handlers/player-reports.js'
import { registerLegacyMatchTeams } from './legacy-match-teams.js'
import { friendLoginSnapshots } from './friends.js'
import { registerChatShields } from './handlers/chat-shields.js'
import { registerShortcuts } from './handlers/shortcuts.js'
import { pruneItemShortcuts, shortcutSnapshot } from './shortcuts.js'
import { registerPhotoTemplates } from './handlers/photo-templates.js'
import { photoTemplateSnapshot } from './photo-templates.js'
import { registerChatCustomization } from './handlers/chat-customization.js'
import { chatEmojiSnapshot } from './chat-emoji.js'
import { registerPetCosmetics } from './handlers/pet-cosmetics.js'
import { lockedPetBoxes } from './pet-box-locks.js'
import { petSkinsSnapshot } from './pet-skins.js'
import { chatBubbleSnapshot, chatBackgroundSnapshot } from './chat-cosmetics.js'
import { registerStamina } from './handlers/stamina.js'
import {
    prepareStamina,
    finishStamina,
    staminaSyncDue,
    staminaTimerDue,
    tickStamina,
    staminaAttributes,
    forkStaminaState,
    staminaCacheSnapshot,
} from './stamina.js'
import { registerWorldDifficulty } from './handlers/world-difficulty.js'
import { worldDifficultySnapshot } from './world-difficulty.js'
import { worldLevelLogin } from './world-level.js'
import { registerAchievements } from './handlers/achievements.js'
import { registerJourney } from './handlers/journey.js'
import {
    journeyNamed,
    journeyPeriod,
    journeyVisibility,
    insertJourneyUnlock,
    journeySnapshot,
    observeJourney,
    notifyJourney,
    notifyJourneySystemUnlock,
} from './journey.js'
import {
    achievementSnapshot,
    notifyAchievements,
    notifyConditionAchievements,
    notifyCultRankAchievements,
} from './achievements.js'
import { battleProgress, battleNoticeChanged, publishBattleProgress } from './battle-progress.js'
import { takeHeroFavorLevelChange } from './hero-change-sources.js'
import { withCultRankSource } from './cult-rank-context.js'
import { recordLoginDay } from './login-day-progress.js'
import { recordCrisisTrigger, withCrisisOpenings } from './crisis-surprise.js'
import { openPageSnapshot } from './open-page-progress.js'
import { starHealingSnapshot } from './star-healing.js'
import { recordActivityLoginDays } from './activity-login-days.js'
import { ACTIVITY_SYSTEM_ID } from './activity-access.js'
import { registerAbyssData } from './handlers/abyss-data.js'
import { abyssDataSnapshot, abyssWireData } from './abyss-data.js'
import { prepareAbyssRotation, rotationCarry, applyRotationCarry } from './abyss-rotation-carry.js'
import { abyssRotationView } from './abyss-global-view.js'
import { activeAbyssRotation, abyssRotationWatch } from './abyss-rotation.js'
import { abyssClockSnapshot } from './abyss-clock.js'
import { npcArenaClockSnapshot } from './npc-kibo-campaign-clock.js'
import { registerAbyssChallenge } from './handlers/abyss-challenge.js'
import { ensureAbyssScene } from './abyss-scene.js'
import { recoverRetiredAbyssRun } from './abyss-source-recovery.js'
import { abyssClockDue, abyssTaskTags, expireAbyssTimeout } from './abyss-battle.js'
import { installAbyssFormation, abyssDungeonInfo, abyssActorInfo } from './abyss-run.js'
import { homeExchangeDue, homeExchangeLoginData, exchangeClock } from './home-exchange.js'
import { prepareHomeTrading, exchangeOrderSnapshot } from './home-exchange-orders.js'
import { homeTimersSleeping, scheduleHomeTimers } from './home-deadlines.js'
import { ensureReputations, reputationSnapshot } from './reputation.js'
import { materialDungeonSnapshot, materialCampaignSnapshot } from './material-dungeons.js'
import { prepareWeeklyQuota, weeklyDungeonSnapshot, weeklyQuotaDue } from './weekly-dungeons.js'
import { prepareCrisisKeys, crisisKeysDue } from './crisis-keys.js'
import { prepareCropOutcomes } from './crop-rewards.js'
import { reconcileHomeStage } from './home-stage.js'
import { arenaWallDeadline, npcArenaTickDue, forkNpcArenaRuntime, tickNpcArena } from './npc-kibo-service.js'
import { secondsToArenaMs } from './npc-kibo-time.js'
import { arenaEntryStatus, arenaEntryHand } from './npc-kibo-clock.js'
import { npcArenaStatistics } from './npc-kibo-statistics.js'
import { npcArenaOutcome } from './npc-kibo-result.js'
import { arenaRosterAttributes, selectedArenaGroup } from './npc-kibo-duel.js'
import { arenaTrainer } from './npc-kibo-trainer.js'
import { ensureFlightUnlocked, explorationSnapshot } from './flight-unlock.js'
import { reconcileDuelAreaLevels } from './kibo-duel-area-levels.js'
import { observeWorldPointExploration } from './world-point-exploration.js'
import { observeMapUnlockExploration } from './exploration-progress.js'
import { observePetExploration } from './pet-exploration.js'
import { observeCollectionExploration } from './world-collection-exploration.js'
import { killExplorationSnapshot } from './kill-exploration.js'
import { observeRegionalPlayableExploration } from './regional-playable-exploration.js'
import { observeRegionalPuzzleExploration } from './regional-puzzle-exploration.js'
import { observePhotoExploration } from './photo-exploration.js'
import { astraxiomSnapshot } from './astraxiom.js'
import { registerNoviceTasks } from './handlers/novice-tasks.js'
import { registerPetEvolution } from './handlers/pet-evolution.js'
import { ensurePlayerCardStandPlates, playerCardSnapshot, playerCardChanges } from './player-card-items.js'
import { refreshPlayerShowcase } from './player-showcase.js'
import { refreshCardStats } from './player-card-stats.js'
import { registerActivities } from './handlers/activities.js'
import { registerFirstShare, firstShareSnapshot } from './activity-first-share.js'
import { registerCultRank } from './handlers/cult-rank.js'
import { cultRankSnapshot } from './cult-rank-progress.js'
import { registerGrowup } from './handlers/growup.js'
import { registerCultTrial } from './handlers/cult-trial.js'
import { cultTrialSnapshot, ensureCultTrialScene, recordCultTrialResult, expireCultTrialRequest } from './cult-trial.js'
import { appendCultInstances } from './cult-trial-history.js'
import { appendStoryInstances } from './story-instance-history.js'
import { cultClockSnapshot, cultTimeoutDue } from './cult-trial-clock.js'
import { worldCampaignClockSnapshot, retainedScenePause } from './world-campaign-clock.js'
import { taskStuckDue, observeTaskStuck } from './task-stuck.js'
import { ensureCultFormation } from './cult-formation.js'
import { registerCultTrialQuery } from './handlers/cult-trial-query.js'
import {
    reconcileCultTrialPreparation,
    cultTrialPreparationAttributes,
    cultTrialPreparationDue,
} from './cult-trial-query.js'
import { hiddenTaskPetGuids } from './task-pet-presentation.js'
import { petSyncPresentation } from './pet-model-presentation.js'
import { mealPackets, finishMealAnimations } from './home-meal-animation.js'
import { refreshFightFavor } from './battle-actor-progress.js'
import { refreshSpentPetFavor } from './pet-favor.js'
import { migratePetGuidIdentity } from './pet-guid-migration.js'
import { initializeFreshStoryClearProofState, bootstrapStoryClearProofs } from './story-clear-proof-migration.js'
import { reconcileTaskPackageScope } from './task-package-scope.js'
import { repairPetCatalog } from './pet-catalog.js'
import { preparePetHandbook, takePetHandbookSync, petHandbookSnapshot } from './pet-handbook.js'
import { handbookAttributeChanges, syncHandbookAttributes, petGrowthBattleScope } from './pet-handbook-sync.js'
import { registerPetHandbook } from './handlers/pet-handbook.js'
import { registerCharKibo } from './handlers/char-kibo.js'
import { claimBossFirstChest, bossFirstChestInfo, recoverBossFirstClears } from './boss-first-chests.js'
import { registerDailyActive } from './handlers/daily-active.js'
import {
    observeActiveSession,
    activePeriod,
    activeCounterSample,
    observeActiveCounters,
    notifyActive,
    initialActiveSnapshot,
    activePeriodDue,
} from './daily-active.js'
import { announcementSnapshot } from './announcements.js'
import { banNotice } from './account-bans.js'
import { maintenanceNotice } from './maintenance.js'
import { prepareSyncPackets, optimizeSyncPackets, finishPreparedSync } from './sync-delta.js'
import { SyncPlan } from './sync-plan.js'
import { registerRepeatEvent } from './handlers/repeat-event.js'
import { claimRepeatFirstPass } from './repeat-event-rewards.js'
import { repeatFormationBefore, validateRepeatFormation } from './repeat-formation.js'
import { repeatSnapshot, repeatTaskSnapshot, observeRepeatStamina } from './repeat-event.js'
import { registerPetCatch } from './handlers/pet-catch.js'
import { refundPendingCatchCards } from './handlers/pet-catch.js'
import {
    clearThrowTimers,
    dueCatchThrows,
    refundTransferredThrows,
    tickCatchThrows,
} from './catch-card-reservations.js'
import { repairCaptureCardOrigins } from './capture-card-origin-repair.js'
import { initializePetSignatureUse } from './pet-signature-use-progress.js'
import { repairCharacterCreationMarker } from './character-creation.js'
import { reconcileFormationPets } from './formation-pets.js'
import { repairPetModelBindings } from './pet-model-eligibility.js'
import { syncCurrencyMirrors, restoreMissingStamina, syncLinkPower } from './currency.js'
import { syncElementStorage } from './element-storage.js'
import { registerGacha } from './handlers/gacha.js'
import {
    registerTrialGroups,
    trialPayload,
    expireTaskTrialGroup,
    restoreMixedTrialGroup,
} from './handlers/trial-groups.js'
import { prepareTaskScenes } from './task-scenes.js'
import { beginSceneTransition } from './scene-transition.js'
import { worldSync, syncTransferredParty, WORLD_MAP_CMD_QUIT, WORLD_MAP_CMD_ENTER } from './handlers/world.js'
import { detachSceneParty, restoreDungeonParty } from './dungeon-party-return.js'
import { worldMarkPayload } from './world-marks.js'
import {
    TaskGraphs,
    unlockAutomaticTasks,
    taskSnapshot,
    taskVisibleAtLevel,
    refreshTaskProgress,
    repairMainTaskTrace,
    nodeConditions,
} from './tasks.js'
import { recoverMissingTaskItems, taskItemSnapshot } from './task-items.js'
import { recoverCachedTaskTimeEvent } from './task-events.js'
import { repairSoulEssenceStars, soulBagDelta } from './equipment.js'
import {
    registerPlayableLifecycle,
    playableSnapshot,
    recoverInterruptedFlyTravel,
} from './handlers/playable-lifecycle.js'
import { registerPetSkill } from './handlers/pet-skill.js'
import { registerRoulette, roulettePayload } from './handlers/roulette.js'
import { upgradeInventory, inventoryBefore, inventoryChanged, inventorySync } from './inventory.js'
import { staminaItemsDue, settleStaminaItems } from './stamina-item-expiry.js'
import { registerMonthly, monthlyPayload } from './monthly-card.js'
import { registerPlayableSaves } from './handlers/playable-saves.js'
import { registerLocalPayments } from './handlers/local-payments.js'
import { registerChat, chatSnapshots } from './handlers/chat.js'
import { registerPlayableEnemies } from './handlers/playable-enemies.js'
import { registerGM } from './handlers/gm.js'
import { registerWorldEvents } from './handlers/world-events.js'
import {
    registerEntrust,
    entrustCorpsesDue,
    flushEntrustCorpses,
    syncEntrust,
    syncClosedChest,
} from './handlers/entrust.js'
import {
    registerStoryCampaign,
    settleStoryCampaignScene,
    recoverStoryCampaignClear,
    resumeWonTaskDungeon,
} from './handlers/story-campaign.js'
import { traceStoryCampaignTask, ensureStoryCampaignScene, storyCampaignSnapshot } from './story-campaign.js'
import {
    entrustInfoSnapshot,
    entrustInstanceSnapshot,
    entrustStarRewardSnapshot,
    ensureEntrustSceneObjects,
    entrustMultiSnapshot,
    currentEntrustMultiSnapshot,
    entrustMultiBaseSnapshot,
    campaignSnapshot,
    entrustChestSnapshot,
    expiredSoloChestStage,
    entrustDamageSnapshot,
} from './entrust.js'
import {
    registerKiboDuel,
    prepareArenaLogin,
    repairPendingDuelEntry,
    arenaAttributePayload,
    kiboDuelSnapshot,
} from './handlers/kibo-duel.js'
import { registerProfileQueries } from './handlers/profile-queries.js'
import { registerPlayerCard } from './handlers/player-card.js'
import { registerSceneShowcase } from './handlers/scene-showcase.js'
import { registerWorldObjects } from './handlers/world-objects.js'
import { registerWorldObjectAoi } from './handlers/world-object-aoi.js'
import { resetWorldObjectAoiSession } from './world-object-aoi.js'

import { sceneObservation, recordEntryWork } from './scene-observation.js'
import {
    householdCalm,
    householdChecks,
    householdInputs,
    productionIdle,
    rememberHousehold,
    sameHousehold,
} from './household-memo.js'
import { prepareFrame } from './wire.js'
import { requestWatch } from './request-watch.js'
import { wholeRequests } from './whole-requests.js'
import { monsterSceneChangeUpdates } from './monster-scene-change.js'
import { registerTransform } from './handlers/transform.js'
import { retirePlayerTransform } from './player-transform-state.js'
import { registerWorldCombat } from './handlers/world-combat.js'
import { registerWorldSearch } from './handlers/world-search.js'
import { trackPet } from './pet-tracking.js'
import { registerWorldCheckpoints } from './handlers/world-checkpoints.js'
import { checkpointSnapshot } from './world-checkpoints.js'
import { recoverInitialDungeonKills } from './task-kills.js'
import { registerAIControl, clientAIReports } from './handlers/ai-control.js'
import { retireCapturedEnemy } from './handlers/world-combat.js'
import { publishSceneEcology, registerEcology } from './handlers/ecology.js'
import { lockProjection, replyEcologyLocks } from './ecology-locks.js'
import { registerRefreshLocks, replyRefreshLock } from './world-refresh-locks.js'
import { worldMapProjection, syncWorldMapUnlocks } from './world-map-unlocks.js'
import { registerMall } from './handlers/mall.js'
import { registerNovicePack, prepareNovicePack, notifyNovicePack } from './novice-pack.js'
import {
    registerPamiMail,
    preparePamiMail,
    pamiMailSnapshot,
    notifyPamiMail,
    notifyPamiSystemUnlock,
} from './pami-mail.js'
import { registerCombat } from './handlers/combat.js'
import { registerPresentation } from './handlers/presentation.js'
import { registerClientState } from './handlers/client-state.js'
import { registerRelease } from './handlers/release.js'
import { releaseFields } from './release-ledger.js'
import { registerHatching } from './handlers/hatching.js'
import { registerHatchCards } from './handlers/hatch-cards.js'
import { hatchCardSyncFields } from './hatch-cards.js'
import { registerProduction } from './handlers/production.js'
import { registerSimpleProduction } from './handlers/simple-production.js'
import { refreshProduction, productionDue } from './production.js'
import { retimeProduction } from './production-time.js'
import {
    settleProductionWork,
    reconcileProductionWork,
    productionWorkDue,
    advanceQuietProduction,
    projectManagedPetSatiety,
} from './production-work.js'
import { refreshHomeWorkState } from './home-work-state.js'
import {
    homeAutomationDue,
    cropStagePresentation,
    homeAutomationBoundary,
    requireFarmEditReady,
    farmDepartureDue,
    checkpointFarmDeparture,
    homeClientDriven,
    reconcileHomeAutomation,
    settleHomeAutomation,
    validateHomeAutomationPolicy,
} from './home-automation.js'
import { sealProductionBonuses } from './production-bonus.js'
import { recordWorkFoodTaskWitnesses } from './task-work-food-witness.js'
import { ranchDue, settleRanches, retimeRanches, reconcileRanchTechnology } from './ranch.js'
import { collectionDue, settleCollections, retimeCollections } from './home-collection.js'
import { simpleProductionDue, settleSimpleProducts, simpleProductSnapshot } from './simple-production.js'
import { hasCaptureCardReward } from './capture-card-stock.js'
import { registerTechnology } from './handlers/technology.js'
import { technologyFirstOpenSync, technologyPoints } from './technology.js'
import { registerBuildingPlacement } from './handlers/buildings.js'
import { registerFarming } from './handlers/farming.js'
import { registerFarmWorkers } from './handlers/farm-workers.js'
import { registerProductionWorkers } from './handlers/production-workers.js'
import { registerWorldCollection } from './handlers/world-collection.js'
import { registerCanteen } from './handlers/canteen.js'
import { rebaseCanteenFoodValues } from './canteen-food-ledger.js'
import { registerCooking } from './handlers/cooking.js'
import { registerHome } from './handlers/home.js'
import { registerHomeDorm } from './handlers/home-dorm.js'
import {
    ensureHomeDormitories,
    syncDormResidents,
    activeDormVisit,
    dormTopics,
    dormDayDue,
    hasDormTopic,
} from './home-dorm.js'
import {
    ensureHome,
    ensureHomeCanteens,
    ensureHomeFarmHouses,
    homePayload,
    reconcileHomeBuildShortcuts,
    reconcileHomeCropShortcuts,
} from './home.js'
import { restoreLegacyHomeFormation, isHomeMap } from './home-formation.js'
import { grantRewards } from './rewards.js'
import { mainHeroFormSnapshot, missingMainHeroForms, repairMainHeroType } from './main-hero.js'
import { upgradeEggState } from './eggs.js'
import { registerShops } from './handlers/shops.js'
import { registerItems } from './handlers/items.js'
import { registerSnackBags } from './handlers/snack-bags.js'
import { snackBagsSnapshot } from './snack-bags.js'
import { registerSoulStoryRecords } from './handlers/soul-story-records.js'
import { playerWithSoulStoryRecords } from './soul-story-records.js'
import { registerStory } from './handlers/story.js'
import { registerTasks } from './handlers/tasks.js'
import { registerProgression } from './handlers/progression.js'
import { prepareActorAttributes, publishMountSpeed, syncBattle, syncHeroGrowthBattle } from './battle.js'
import { mountSpeedBand } from './mount-speed.js'
import { findActor } from './roster-index.js'
import { upgradeSkillState } from './skills.js'
import { randomBytes, randomInt } from 'node:crypto'
import { seedPlayer } from './player.js'
import { repairPetProfiles } from './pets.js'
import {
    mountPayload,
    repairMountSelection,
    initializeFlightMount,
    applyMountUnlocks,
    ownedMountSaddles,
} from './mounts.js'
import { isNormalStarterProfile } from './starter-profile.js'
import { GameError, ensure, textValue } from './handlers/common.js'

import { registerCore } from './handlers/core.js'
import { registerClientSettings } from './client-settings.js'
import { registerPhotoTextCheck } from './photo-text-check.js'
import { registerAIHeroes } from './handlers/ai-heroes.js'
import { repairSavedWorldRepairs } from './world-repairs.js'
import { ensureAppearance, clothesSnapshot, heroSkinsSnapshot, appearanceRewardPackets } from './appearance.js'
import { registerCollection } from './handlers/collection.js'
import { registerWorld, reconcileSceneMountState } from './handlers/world.js'
import { registerMail } from './handlers/mail.js'
import { registerBulletRebounds } from './bullet-rebound.js'
import { registerVehicles, vehicleSnapshot, vehicleBattleAttributes } from './vehicles.js'
import { restoreVehicleGuids } from './vehicle-guid.js'
import { mailboxLegacyPush } from './mailbox.js'
import { deliverMonthlyNotice, monthlyNoticeDue } from './monthly-notices.js'
import { tryReadQuery } from './read-query-paths.js'
import { registerClientReports } from './client-reports.js'
import { sceneModePayload } from './scene-mode.js'
import { projectCurrentHeroes, suspendUnavailableHeroFormations } from './hero-compatibility.js'
import { repairHeroAccessorySlots } from './hero-accessory-slots.js'
import { suspendUnavailableTasks } from './task-compatibility.js'
import { projectTaskHistory } from './task-history-projection.js'
import { registerAppearancePresets, clothesPresetsSnapshot } from './appearance-presets.js'
import { publishCombatEnemyActivations, replayCombatEnemyTerminals } from './handlers/world-combat.js'
import { registerGiftCodes } from './gift-codes.js'
const unchangedReadQueries = new Set([
    'CSProtoClientQueryObjInfo',
    'CSProtoTaskNodeTargetWayPointId',
    'CSProtoMultiCampaignSetTeamOptionReq',
    'CSProtoPlayerInfo',
    'CSProtoGetMailboxSummary',
    'CSProtoListMails',
    'CSProtoSyncMailbox',
    'CSProtoShopInfoReq',
    'CSProtoListShopArrayItems',
    'CSProtoWorldEcologyReset',
    'CSProtoMallReddotSet',
    'CSProtoGetTrialGroup',
    // Real first-load changes still persist; an unchanged loading ACK/retry
    // must not rewrite the whole profile merely to resend appearance data.
    'CSProtoMultiCampaignPlayerLoadFinish',
])
const deferredTaskProgress = new Set([
    'CSProtoTaskClientBefore',
    'CSProtoTaskClientCondAfter',
    'CSProtoTaskClientAfter',
    'CSProtoMultiTaskClientBefore',
    'CSProtoMultiTaskClientCondAfter',
    'CSProtoMultiTaskClientAfter',
    'CSProtoTaskClientTrace',
])
const deferredMessages = new Set([
    ...deferredTaskProgress,
    'CSProtoWorldDifficultyRedPointSet',
    'CSProtoRescueObj',
    'CSProtoRescueCancel',
    'CSProtoReviveHero',
    'CSProtoBattleInfoReduce',
    'CSProtoSkillStart',
    'CSProtoSkillStop',
    'CSProtoCreateBullet',
    'CSProtoBulletActionChange',
    'CSProtoFightBreak',
    'CSProtoBreakCombineAttackBegin',
    'CSProtoTeamCombineAttackBegin',
    'CSProtoBreakCombineAttackPlayerEnd',
    'CSProtoKiboDuelBTTreeRunning',
    'CSProtoSkillEffectDone',
    'CSProtoRequestHeroElement',
    'CSProtoMonsterSceneChange',
    'CSProtoShieldInfo',
    'CSProtoShieldInfoDel',
    'CSProtoPerfectDefense',
    'CSProtoCombineAttackBegin',
    'CSProtoCombineAttackEnd',
    'CSProtoStateUpdate',
    'CSProtoPlayableStart',
    'CSProtoWorldEventTrigger',
    'CSProtoWorldEcologyStep',
])
// These handlers can run task actions or settle progression in the same
// transaction. Only a trace preference is independent of node execution.
const durableProgress = new Set([
    ...[...deferredTaskProgress].filter((name) => name !== 'CSProtoTaskClientTrace'),
    'CSProtoPlayableStart',
    'CSProtoWorldEventTrigger',
    'CSProtoWorldEcologyStep',
])
function taskProgressChanged(draft, base) {
    return (
        draft.world.map_id !== base.world.map_id ||
        // The first movement on the destination map only closes an existing
        // transition. The transfer itself was durable before the client moved.
        (draft.world.scene_transition && draft.world.scene_transition !== base.world.scene_transition) ||
        (draft.taskEvents !== base.taskEvents && !equalData(draft.taskEvents, base.taskEvents)) ||
        (draft.tasks !== base.tasks && !equalData(draft.tasks, base.tasks))
    )
}
// These client deltas have replies, but must not reset the relation graph or
// use ordinary request persistence while combat is running.
const fastCombatReplies = new Set([
    'CSProtoTeamCombineAttackBegin',
    'CSProtoReportSKillVector3',
    'CSProtoWorldMapPlayerPlayerAction',
    'CSProtoObjHatredIncSync',
    'CSProtoPlayerHatredIncSync',
    'CSProtoHatredResetSync',
    'CSProtoHatredResetToHomeSync',
    'CSProtoKiboDuelArenaSummonReq',
    'CSProtoPVEEnemySummonReq',
    'CSProtoControlMapAI',
])
const fastCombatTelemetry = new Set([
    'CSProtoSkillFailVec',
    'CSProtoComboStart',
    'CSProtoRescueObj',
    'CSProtoRescueCancel',
    'CSProtoReviveHero',
    'CSProtoKiboDuelArenaAutoFightSync',
    'CSProtoKiboCastUltraSkill',
    'CSProtoKiboDuelPlaySummonActionFinish',
    'CSProtoSkillStart',
    'CSProtoSkillStop',
    'CSProtoCreateBullet',
    'CSProtoBulletActionChange',
    'CSProtoFightBreak',
    'CSProtoKiboDuelBTTreeRunning',
    'CSProtoSkillEffectDone',
    'CSProtoMonsterSceneChange',
    'CSProtoShieldInfo',
    'CSProtoShieldInfoDel',
    'CSProtoPerfectDefense',
])
const combatJournals = ['breakDamageElements', 'serverBreakHurtReceipts']
const reportAssets = ['sbag_infos', 'soulessence_infos', 'attr_infos']
const battleResidents = new WeakMap()
function lazyCopy(target, key, value) {
    function install(next) {
        Object.defineProperty(target, key, { value: next, enumerable: true, writable: true, configurable: true })
        return next
    }
    Object.defineProperty(target, key, {
        get: () => install(copyData(value)),
        set: install,
        configurable: true,
        enumerable: true,
    })
}
function forkWithoutPets(base) {
    const { pets, ...other } = base
    // Like pets, these journals detach on first write (combat-break.js).
    // Leave placeholders only for existing fields to preserve key order.
    const combat = other.combat,
        shareJournals = combat && (Object.hasOwn(combat, 'breakDamageElements') || combat.serverBreakHurtReceipts)
    if (shareJournals) {
        other.combat = combatHeader(combat)
        for (const key of combatJournals) if (Object.hasOwn(combat, key)) other.combat[key] = undefined
    }
    const draft = deserialize(serialize(other))
    if (shareJournals) {
        if (Object.hasOwn(combat, 'breakDamageElements')) carryDamageJournal(combat, draft.combat)
        if (Object.hasOwn(combat, 'serverBreakHurtReceipts'))
            draft.combat.serverBreakHurtReceipts = combat.serverBreakHurtReceipts
    }
    return { ...draft, pets }
}
// Keep the ordinary observers. Only in-flight solo telemetry and unfinished
// achievement counters can wait for the existing combat flush.
const summonRuntimeKeys = new Set([
    'summons',
    'summonRequests',
    'summonSession',
    'skills',
    'entities',
    'bullets',
    'elements',
    'hatred',
    'energyNaturalRemainders',
    'energyRemainders',
    'energyLocalTimeMs',
    'energyLocalRunning',
    'energyUpdatedAtMs',
    'energyUpdatedAt',
    'energyRecoverActive',
    'starHealAt',
    'energyActorKey',
    'energyModel',
    'energySpecs',
    'petSp',
])
// What a storage-5 request may leave to the timed save, besides unfinished
// achievement totals. A lost summon goes with the fight it belonged to, so its
// number may be given out again: no other record outside this state knows it.
const summonFields = (name, branch) =>
    branch === 'combat' ? summonRuntimeKeys.has(name) : !branch && name === 'nextSummonSequence'
const controlFields = (name, branch) => branch === 'world' && name === 'control_ready'
// A pause only moves the clocks of the running scene. Dungeon runs keep their
// own clock in the run, and such a pause is still stored at once.
const pauseFields = (name, branch) =>
    branch === 'combat'
        ? name === 'heroCooldowns' || summonRuntimeKeys.has(name)
        : branch === 'world'
          ? name === 'pause'
          : ['worldCampaignClock', 'heroFoodPause'].includes(branch ?? name)
const weatherFields = (name, branch) => branch === 'world' && name === 'weather'
const timedFields = new Map([
    ['CSProtoCreateSummon', summonFields],
    ['CSProtoRemoveSummon', summonFields],
    ['CSProtoSwitchGroupControlEnd', controlFields],
    ['CSProtoGamePause', pauseFields],
    ['CSProtoDayWeatherSync', weatherFields],
])
function persistCombatNotice(draft, base, summon = false) {
    const before = base.achievements?.entries,
        after = draft.achievements?.entries
    if (before && after && before !== after) {
        for (const id of Object.keys(after)) {
            const entry = after[id]
            if (
                (entry.finishTime || entry.claimed || before[id]?.finishTime || before[id]?.claimed) &&
                !isDeepStrictEqual(entry, before[id])
            )
                return true
        }
        for (const id of Object.keys(before)) if (!Object.hasOwn(after, id)) return true
    }
    const expected = { ...base }
    if (!summon) expected.world = { ...base.world, control_ready: draft.world.control_ready }
    if (summon && draft.combat && base.combat) {
        expected.combat = { ...base.combat }
        for (const key of summonRuntimeKeys)
            if (Object.hasOwn(draft.combat, key)) expected.combat[key] = draft.combat[key]
    }
    if (before && after) expected.achievements = { ...base.achievements, entries: after }
    return !isDeepStrictEqual(draft, expected)
}
function forkCombatNotice(base) {
    const draft = forkWithoutPets(base)
    draft.pets = structuredClone(base.pets)
    return draft
}
function forkMovement(base, request) {
    const draft = { ...base, world: { ...base.world, pos: { ...base.world.pos } } }
    // Attribute readiness may consume a charge notice before movement is validated.
    if (pendingChargeActors(base, request)) draft.combat = forkCombatJournal(base.combat, true)
    return draft
}
// StateUpdate replaces these roots when it also publishes a cooldown,
// consumes a task signal, advances arena state or expires a medicine.
function movementOnly(state, base) {
    const w = state.world,
        old = base.world
    return (
        state.combat === base.combat &&
        state.medicine === base.medicine &&
        state.tasks === base.tasks &&
        state.taskEvents === base.taskEvents &&
        state.taskRangeSignals === base.taskRangeSignals &&
        w.scene_transition === old.scene_transition &&
        w.eventRuntime === old.eventRuntime &&
        w.map_id === old.map_id &&
        old.pos &&
        Object.keys(old.pos).length === 3 &&
        Number.isSafeInteger(old.pos.x) &&
        Number.isSafeInteger(old.pos.y) &&
        Number.isSafeInteger(old.pos.z)
    )
}
// Only cache validation of immutable v5 modules. A changed GUID allocator
// or a mutable replacement always runs the original repairs.
const validatedSouls = new WeakSet()
const assetsBefore = new WeakMap()
function prepareWorldAppearance(context) {
    refreshWorldBossRespawns(context, { force: true })
    refreshRandomHabitats(context, { before: true })
    refreshWorldEnemyRespawns(context, { force: true })
    prepareWeeklyRareKibo(context)
}
// Published lists keep their pre-handler identities. Mutable legacy lists
// still need a snapshot before a handler can splice or change a row.
function priorIds(rows = [], field = 'guid') {
    const read = () => rows.map((row) => row[field])
    let ids = Object.isFrozen(rows) ? undefined : read()
    return () => (ids ??= read())
}

const stationRequests = new Set([
    'CSProtoPetStationed',
    'CSProtoChoseAutoWorkPet',
    'CSProtoRanchSetPetOption',
    'CSProtoPetStationInHomeHub',
])
const workFields = new Set([
    'work_status',
    'work_build',
    'capacity_id',
    'station_lock',
    'auto_state',
    'work_pause',
    'work_start_time',
    'satiety_val',
])
const timedWorkFields = new Set(['auto_state', 'work_pause', 'work_start_time', 'satiety_val'])
function onlyWorkChanged(pet, old, allowed = workFields) {
    // A stationed mount or former carrier must take the normal battle path.
    for (const key of Object.keys(old)) if (!allowed.has(key) && !sameData(pet[key], old[key])) return false
    for (const key of Object.keys(pet)) if (!allowed.has(key) && !Object.hasOwn(old, key)) return false
    return true
}

function timedWorkerProfiles(state, mount) {
    return editedPetProfiles(
        state,
        (pet, old) =>
            pet.work_build > 0 &&
            pet.guid !== mount &&
            (!pet.hero_id || pet.hero_id === '0') &&
            onlyWorkChanged(pet, old, timedWorkFields),
    )
}

// Permanent rewards append to the roster. A number of producers (notably
// gacha) already initialized the actors. Only schedule those still missing
// vitals, once after all grants in this transaction have settled.
function includeNewHeroActors(c, previousLength) {
    const heroes = heroView(c.state)
    if (heroes.length <= previousLength) return
    const vitals = readDraftField(readDraftBranch(c.state.player, 'heros_info'), 'battle_infos')
    let topicsChanged = false
    for (let i = previousLength; i < heroes.length; i++) {
        const hero = heroes[i]
        if (hero.trail || hero.trial || hero.is_trial || hero.abyss || hero.type === 2) continue
        topicsChanged ||= hasDormTopic(c.tables, hero)
        if (vitals.some((row) => row.hero_id === hero.guid)) continue
        const update = (c.heroGrowth ??= { owners: new Set() })
        update.owners.add(hero.guid)
        update.skipHeroProfile = false
        update.attributesChanged = true
        update.skillsOnly = false
    }
    // 6215 clears the client dictionary. Publish one complete list after
    // all permanent grants, even when gacha already created the actors.
    if (topicsChanged) c.pushBefore('SCProtoHomeHeroStoryInfoNtf', dormTopics(c.tables, c.state, c.now))
}
// Writers replace these ledgers. A private whole-player draft (e.g. mail)
// can also replace an unchanged ledger, so verify only on identity change.
function ledgerChanged(previous, current) {
    return previous !== current && JSON.stringify(previous) !== JSON.stringify(current)
}
// Only skip known, unmodified boxed pets on an append. Replacements, new
// entities and active workers still pass through the normal presentation.
function acquisitionBaseline(tables, state, session) {
    const profiles = session.syncCache?.get('CSProtoPetInfoSync.rows')
    const roster = petView(state)
    if (!profiles?.size || !Object.isFrozen(roster)) return
    return {
        roster,
        profiles,
        attributes: session.syncCache.get('battle.attrs'),
        totems: [...homeTotemAttributes(tables, state)],
    }
}
function acquisitionDelta(tables, state, previous, roster, previousMount, handbookBefore) {
    if (roster.length <= previous.roster.length || previous.roster.some((row, i) => row.guid !== roster[i].guid)) return
    const bonusChanged = handbookAttributeChanges(tables, state, handbookBefore)
    const profiles = [],
        unchanged = new Set()
    for (const [i, pet] of roster.entries()) {
        if (
            previous.roster[i] !== pet ||
            !Object.isFrozen(pet) ||
            pet.work_status ||
            pet.work_build ||
            pet.station_lock ||
            pet.guid === previousMount ||
            pet.guid === state.world.mount ||
            (pet.hero_id && pet.hero_id !== '0') ||
            !previous.profiles.has(pet.guid)
        ) {
            profiles.push(pet)
        } else if (previous.attributes?.has(pet.guid) && !bonusChanged?.(pet)) unchanged.add(pet.guid)
    }
    if (ledgerChanged(previous.totems, [...homeTotemAttributes(tables, state)])) return { profiles }
    return { profiles, unchanged }
}
function forkV5Report(base, owned = false) {
    const state = forkBattleReport(base, true)
    // A redone report may write anywhere, including lists normally sealed.
    if (owned) {
        state.player.basic_info = copyData(base.player.basic_info)
        state.tasks = copyData(base.tasks)
    }
    const player = state.player
    const original = base.player
    assetsBefore.set(state, { player: original, events: base.taskEvents })
    if (!Object.isFrozen(base.taskEvents)) {
        lazyCopy(state, 'taskEvents', base.taskEvents)
        registerDraftView(state, (key) =>
            key === 'taskEvents' && Object.getOwnPropertyDescriptor(state, key)?.get ? base.taskEvents : state[key],
        )
    }
    for (const key of reportAssets) if (Object.hasOwn(original, key)) lazyCopy(player, key, original[key])
    // Every hit reads equipped souls to derive attributes. Let trusted readers
    // borrow the published assets until this report actually writes them.
    registerDraftView(player, (key) =>
        reportAssets.includes(key) && Object.getOwnPropertyDescriptor(player, key)?.get ? original[key] : player[key],
    )
    return forkAchievementSources(base, state)
}
// Shared runs and arenas have their own actors and clocks.
function battleResident(session, state, base) {
    if (state.sharedTeamRun || state.combat?.npcDuel) return
    let resident = battleResidents.get(session)
    if (!resident) battleResidents.set(session, (resident = new BattleResident()))
    resident.begin(session.id, base)
    return resident
}
function observeSettled(resident, key, state, observe) {
    if (resident?.settled(key, state, observe)) return
    if (!observe(state)) resident?.settle(key, state, observe)
}
function prepareBattleAssets(state, original) {
    const { sbag_infos: bag, soulessence_infos: souls } = original
    if (!validatedSouls.has(souls)) {
        repairSoulEssenceStars(state)
        if (Object.isFrozen(souls) && isDeepStrictEqual(souls, state.player.soulessence_infos))
            validatedSouls.add(souls)
    }
    upgradeInventory(state, Object.getOwnPropertyDescriptor(state.player, 'sbag_infos')?.get ? bag.items : undefined)
}
function assetChanged(player, key, original) {
    const before = original[key]
    const d = Object.getOwnPropertyDescriptor(player, key)
    if (d?.get || equalData(before, player[key])) {
        player[key] = before
        return false
    }
    return JSON.stringify(before) !== JSON.stringify(player[key])
}
// A whole player packet leaves the bags to messages of their own. Only read
// the rest: opening every list would copy it and compare it again when saving.
function playerHeader(player) {
    const header = {}
    for (const key of Object.keys(player))
        if (key !== 'sbag_infos' && key !== 'soulessence_infos') header[key] = readDraftField(player, key)
    return header
}
function shareNested(value) {
    const copy = { ...value }
    for (const key of Object.keys(copy)) freezeData(copy[key])
    return copy
}
function forkBattleReport(base, lazy = false) {
    const player = base.player,
        combat = base.combat
            ? Object.assign(forkCombatJournal(base.combat, false, lazy), {
                  entities: { ...base.combat.entities },
                  ...(lazy ? {} : { elements: { ...base.combat.elements } }),
                  bullets: { ...base.combat.bullets },
                  petSp: { ...base.combat.petSp },
                  energyRemainders: { ...base.combat.energyRemainders },
                  energyNaturalRemainders: { ...base.combat.energyNaturalRemainders },
              })
            : undefined
    const draft = forkWorldObjects(base, {
        ...base,
        combat,
        player: {
            ...player,
            // Reports read the account header but rarely change it. Its lists
            // are sealed once and shared; writers already replace them.
            basic_info: lazy ? shareNested(player.basic_info) : copyData(player.basic_info),
            attr_infos: lazy ? player.attr_infos : copyData(player.attr_infos),
            sbag_infos: lazy ? player.sbag_infos : copyData(player.sbag_infos),
            soulessence_infos: lazy ? player.soulessence_infos : copyData(player.soulessence_infos),
            heros_info: { ...player.heros_info, battle_infos: copyData(player.heros_info.battle_infos) },
        },
        // Seal the copy, as a loaded save is, so that later reports share it.
        tasks: !lazy
            ? copyData(base.tasks)
            : Object.isFrozen(base.tasks)
              ? base.tasks
              : freezeData(copyData(base.tasks)),
        taskEvents: lazy ? base.taskEvents : copyData(base.taskEvents),
        ...(base.entrust?.run
            ? {
                  entrust: { ...base.entrust, records: { ...base.entrust.records }, run: { ...base.entrust.run } },
              }
            : {}),
        ...(base.storyCampaign
            ? { storyCampaign: { ...base.storyCampaign, completed_scenes: [...base.storyCampaign.completed_scenes] } }
            : {}),
        ...(base.cultTrial ? { cultTrial: { ...base.cultTrial } } : {}),
        ...(base.abyssRun
            ? {
                  abyssRun: {
                      ...base.abyssRun,
                      dead_hero_ids: base.abyssRun.dead_hero_ids.slice(),
                      pet_hp: { ...base.abyssRun.pet_hp },
                  },
              }
            : {}),
    })
    return markBorrowedState(draft)
}
function settlesFastEnergy(name) {
    return name === 'CSProtoSkillStart' || fastCombatReplies.has(name)
}
function forkFastCombat(base, name, request) {
    if (name === 'CSProtoReportSKillVector3') return { ...base, world: { ...base.world } }
    const battle = base.combat ? forkCombatJournal(base.combat, true) : undefined,
        state = { ...base, ...(battle ? { combat: battle } : {}) }
    // The roll receipt is outside combat and may be the save's first one.
    if (name === 'CSProtoSkillFailVec') state.petSkillRolls = { ...base.petSkillRolls }
    if (name === 'CSProtoRescueObj') {
        const targets = new Set((request.rescue_infos ?? []).map((row) => String(row.tar_uuid ?? '0')))
        state.player = {
            ...base.player,
            heros_info: {
                ...base.player.heros_info,
                battle_infos: base.player.heros_info.battle_infos.map((info) =>
                    targets.has(info.hero_id) ? { ...info } : info,
                ),
            },
        }
        if (battle) battle.entities = { ...battle.entities }
    }
    if (name === 'CSProtoReviveHero') {
        const id = String(request.hero_uuid ?? '0')
        state.player = {
            ...base.player,
            heros_info: {
                ...base.player.heros_info,
                battle_infos: base.player.heros_info.battle_infos.map((info) =>
                    info.hero_id === id ? { ...info } : info,
                ),
            },
        }
        if (battle) battle.entities = { ...battle.entities }
    }
    // Both settle energy, which writes SP and its remainders in place.
    const settles = settlesFastEnergy(name)
    if (settles && base.player?.heros_info?.battle_infos)
        state.player = {
            ...base.player,
            heros_info: {
                ...base.player.heros_info,
                battle_infos: copyData(base.player.heros_info.battle_infos),
            },
        }
    if (!battle || battle.map_id !== base.world.map_id) return state
    // combatState expires bullets on every access, even when the handler itself
    // only touches a skill. Copy the map so a failed request cannot prune live data.
    battle.bullets = { ...battle.bullets }
    if (fastCombatReplies.has(name) && battle.hatred)
        battle.hatred = Object.fromEntries(
            Object.entries(battle.hatred).map(([field, entries]) => [
                field,
                Object.fromEntries(Object.entries(entries).map(([id, info]) => [id, { ...info }])),
            ]),
        )
    if (name === 'CSProtoSkillStart' || name === 'CSProtoSkillStop') battle.skills = { ...battle.skills }
    if (settles) {
        battle.petSp = { ...battle.petSp }
        battle.energyRemainders = { ...battle.energyRemainders }
        battle.energyNaturalRemainders = { ...battle.energyNaturalRemainders }
    }
    if (name === 'CSProtoBulletActionChange')
        for (const action of request.action_info ?? []) {
            const id = String(action.bullet_id ?? '0')
            if (battle.bullets[id]) battle.bullets[id] = { ...battle.bullets[id] }
        }
    if (name === 'CSProtoMonsterSceneChange') battle.monsterScenes = { ...battle.monsterScenes }
    if (name === 'CSProtoFightBreak') battle.breakValues = { ...battle.breakValues }
    if (name === 'CSProtoPerfectDefense') battle.perfectDefenses = { ...battle.perfectDefenses }
    if (name === 'CSProtoSkillEffectDone') battle.skillEffects = { ...battle.skillEffects }
    if (name === 'CSProtoShieldInfo' || name === 'CSProtoShieldInfoDel') battle.shields = { ...battle.shields }
    return state
}
const defaultGameClock = () => Math.floor(Date.now() / 1000)

function requireProductionWorkModel(state, policy, inspectEpochs = true) {
    const home = state.home
    if (!home) return
    const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
    const ledgerPresent = Object.hasOwn(home, 'productionWork')
    if (ledgerPresent) {
        const ledger = readDraftField(home, 'productionWork')
        ensure(
            object(ledger) &&
                ledger.version === 1 &&
                object(ledger.jobs) &&
                object(ledger.pets) &&
                object(ledger.stats) &&
                Number.isSafeInteger(ledger.nextEpoch) &&
                ledger.nextEpoch > 0,
            'Persistent production work ledger is malformed',
            ErrorCode.GameConfig,
        )
    } else if (inspectEpochs) {
        // Only the already-loaded login/tick state is inspected. An isolated
        // epoch must not fall back to wall-clock completion without its ledger.
        for (const jobs of Object.values(readDraftField(home, 'productionJobs') ?? {})) {
            if (!Array.isArray(jobs)) continue
            for (const job of jobs) {
                if (!object(job) || !Object.hasOwn(job, 'workEpoch')) continue
                ensure(
                    Number.isSafeInteger(job.workEpoch) && job.workEpoch > 0,
                    'Isolated production work epoch is malformed',
                    ErrorCode.GameConfig,
                )
                throw new GameError(
                    'Persistent production work ledger is missing for its saved epoch',
                    ErrorCode.GameConfig,
                )
            }
        }
    }
    ensure(
        !ledgerPresent || policy,
        'Persistent production work requires its configured accounting model',
        ErrorCode.GameConfig,
    )
}

// 9131 forece_refresh clears both global and personal elements. Only
// advertise an empty world cache when no live source needs replay.
function emptySoloWorldBuffs(state) {
    if (readDraftField(state, 'sharedTeamRun') || hasActiveHeroFood(state)) return false
    const personal = readDraftField(state, 'personalBuffSources'),
        medicine = readDraftField(state, 'medicine')
    const empty = (rows) =>
        rows != null && typeof rows === 'object' && !Array.isArray(rows) && !Object.keys(rows).length
    return (personal === undefined || empty(personal)) && (medicine === undefined || empty(medicine?.tracked))
}

// Only an in-process administrative caller can attach a mutation to a frame.
// No network protocol, command string or decoded request can supply a handler.
const administrativeEdits = new WeakMap()

// Keep the no-transfer observer independent of combat clocks and rosters.
// Only capture the outgoing party once, before the first real map change.
function prepareTaskTransition(c, login = false) {
    let party
    const changed = prepareTaskScenes(c.tables, c.state, {
        login,
        beforeTransfer() {
            if (!c.state.sharedTeamRun) party = detachSceneParty(c)
        },
    })
    return changed && { party }
}

function complete(steps) {
    let step
    do step = steps.next()
    while (!step.done)
    return step.value
}
export class Game {
    // Crafting and timed duty share the same canteen. Only split a batch
    // when both clocks can consume food. Use the normal queue order on ties.
    settleTimedHome(state, now, clientDriven = false, meals, onlineFrom) {
        let productionAtNow
        const petRevision = state.petRevision
        let restocked = false
        const beforeMeal = (at, restock) => {
            const next = state.home.productionWork?.nextAt
            if (
                !restock &&
                (next == null || next > at || !state.home.builds.some((b) => b.pet_canteen?.food_value > 0))
            )
                return
            const work = this.reviewProduction(state, at, 'meal', undefined, meals)
            if (at === now) productionAtNow = work
        }
        const result = settleHomeAutomation(this.tables, state, now, this.rng, this.homeAutomationPolicy, {
            clientDriven,
            meals,
            onlineFrom,
            beforeMeal: this.productionWorkPolicy ? beforeMeal : undefined,
            afterRestock: this.productionWorkPolicy
                ? (at) => {
                      restocked = true
                      const work = this.reviewProduction(state, at, 'restock', undefined, meals)
                      if (at === now) productionAtNow = work
                  }
                : undefined,
        })
        if (restocked) result.restocked = true
        if (productionAtNow) result.productionAtNow = productionAtNow
        if (state.petRevision !== petRevision) result.petChanged = true
        return result
    }
    reviewProduction(state, requestedAt, phase = 'settle', revisionBase, meals) {
        if (!this.productionWorkPolicy) return { changed: false, homeChanged: false, petChanged: false }
        // A capped farm pass has not processed later meals yet. The meal
        // callback itself already has the live cursor, ahead of the saved one.
        const previousHome = readDraftBranch(state, 'home'),
            farm =
                this.homeAutomationPolicy &&
                phase !== 'meal' &&
                phase !== 'restock' &&
                readDraftField(previousHome, 'automation')?.farm,
            now = farm?.behind ? Math.min(requestedAt, farm.from) : requestedAt,
            base = revisionBase ?? { home: state.homeRevision ?? 0, pet: state.petRevision ?? 0 },
            // Unmetered jobs can precede metered ones after an upgrade. Resolve
            // their end times before projecting the following queue slots.
            retimed = retimeProduction(this.tables, state, now, this.productionWorkPolicy),
            result = (phase === 'reconcile' || phase === 'restock' ? reconcileProductionWork : settleProductionWork)(
                this.tables,
                state,
                now,
                this.productionWorkPolicy,
                meals,
                requestedAt,
            ),
            // Before a free worker can be released from a finished queue.
            sealed = sealProductionBonuses(this.tables, state, now, this.rng),
            projected = refreshProduction(state, now),
            taskWitnessChanged =
                result.homeChanged &&
                recordWorkFoodTaskWitnesses(
                    state,
                    previousHome,
                    now,
                    () => (this.workFoodWitnessGraphs ??= new TaskGraphs(this.tables)),
                )
        if (result.homeChanged && (state.homeRevision ?? 0) === base.home) state.homeRevision = base.home + 1
        if (result.petChanged && (state.petRevision ?? 0) === base.pet) state.petRevision = base.pet + 1
        return {
            ...result,
            changed: result.changed || sealed || retimed || projected || taskWitnessChanged,
            taskWitnessChanged,
            homeChanged: result.homeChanged || retimed || projected || (state.homeRevision ?? 0) !== base.home,
            petChanged: result.petChanged || (state.petRevision ?? 0) !== base.pet,
        }
    }
    constructor(
        protocol,
        store,
        tables,
        {
            clock = defaultGameClock,
            arenaClockMs = clock === defaultGameClock ? Date.now : null,
            rng = randomInt,
            crcDelay = 0,
            globalZoneId = 0,
            gmEnabled = true,
            starterProfile = 'normal',
            offlinePayments = true,
            syncOptimization = true,
            queryReadOptimization = true,
            gachaPolicy = undefined,
            catchPolicy = undefined,
            tourPolicy = undefined,
            giftCodeConfig = undefined,
            productionWorkPolicy = undefined,
            homeAutomationPolicy = undefined,
            mutationTest = undefined,
            mutationEnabled = !!mutationTest || mutationPolicy().runtimeEnabled,
            mutationSourceRuntime = mutationEnabled ? createMutationSourceRuntime() : undefined,
            rebornDoorRuntime = undefined,
        } = {},
    ) {
        this.announcementBaseUrl = 'http://127.0.0.1:20001/'
        this.requests = new RequestKernel()
        this.syncOptimization = syncOptimization
        this.queryReadOptimization = queryReadOptimization
        ensure(
            ['normal', 'sandbox'].includes(starterProfile),
            'Unknown new-account starter profile',
            ErrorCode.GameConfig,
        )
        this.newAccountStarterProfile = starterProfile
        // The runtime supplies the approved local model; isolated verification
        // may inject the same model explicitly without changing its rules.
        this.productionWorkPolicy = productionWorkPolicy
        this.homeAutomationPolicy = validateHomeAutomationPolicy(homeAutomationPolicy)
        this.rebornDoors = rebornDoorRuntime ?? createRebornDoorRuntime(tables)
        ensure(
            mutationSourceRuntime === undefined ||
                (mutationSourceRuntime &&
                    ['prepare', 'paid', 'complete'].every((name) => typeof mutationSourceRuntime[name] === 'function')),
            'Invalid mutation source service',
            ErrorCode.GameConfig,
        )
        // Keep paid-claim state scoped to this game and its own store.
        this.mutationSourceRuntime = mutationSourceRuntime
        // Only the newest successfully entered connection may receive an idle
        // abyss settlement. The TCP layer additionally checks the socket owner.
        this.abyssTickOwners = new Map()
        this.clock = clock
        this.arenaClockMs = arenaClockMs
        this.rng = rng
        this.crcDelay = crcDelay
        // The client composes the display UID. Local player IDs stay uint32.
        if (!Number.isInteger(globalZoneId) || globalZoneId < 0 || globalZoneId > 0xffffffff)
            throw Error('Invalid global zone ID')
        this.globalZoneId = globalZoneId
        this.releaseResetHour = Number(tables.get('game').find((r) => r.title === 'DAILY_REFRESH_TIME')?.value ?? 4)
        this.protocol = protocol
        this.store = store
        this.tables = tables
        this.systemUnlocks = new SystemUnlocks(tables)
        this.handlers = new Map()
        this.transactionPolicies = new Map()
        this.unavailableProtocolHandlers = new Map()
        const on = (name, handler, transaction) => {
            const registration = protocolHandlerEntry(protocol, name)
            if (registration.status !== 'active') {
                this.unavailableProtocolHandlers.set(registration.name, registration)
                return
            }
            const e = registration.entry
            if (this.handlers.has(e.id)) throw Error(`Duplicate handler ${name}`)
            this.handlers.set(e.id, handler)
            if (transaction) this.transactionPolicies.set(e.id, Object.freeze(transaction))
        }
        registerTrialGroups(on, tables)
        registerAbyssData(on, tables)
        registerAbyssChallenge(on)
        registerPlayableSaves(on)
        registerRoulette(on)
        registerMaterialStoryVoting(on)
        registerMaterialStory(on)
        registerGeneFruit(on)
        registerPetMutations(on, this.tables, { enabled: mutationEnabled })
        registerPetStarSoul(on)
        registerPetPotentialTraining(on, this.tables)
        registerPetSkill(on)
        registerPetHandbook(on)
        registerCharKibo(on)
        on('WorldBossChestGetReq', claimBossFirstChest)
        registerDailyActive(on)
        registerPetCatch(on, catchPolicy)
        registerRepeatEvent(on)
        registerPetEvolution(on)
        registerPetCosmetics(on)
        registerAppearancePresets(on)
        registerVehicles(on)
        registerPlayableLifecycle(on, tables)
        const runGM = registerGM(on, { enabled: gmEnabled })
        registerCore(on)
        registerClientSettings(on)
        registerPhotoTextCheck(on)
        registerClientReports(on, protocol)
        registerDownloadStartCompatibility(on)
        this.gacha = registerGacha(on, tables, { policy: gachaPolicy })
        on('AnnounceRequest', (c) => announcementSnapshot(this.announcementBaseUrl, c.now))
        registerAIHeroes(on, tables)
        registerMonthly(on, tables)
        registerLocalPayments(on, tables, store, { enabled: offlinePayments })
        registerChat(on, store, { runGM })
        registerChatShields(on, store)
        registerFriends(on, store)
        registerFriendRemarks(on, store)
        registerPlayerReports(on, store)
        this.legacyMatchTeams = registerLegacyMatchTeams(on, store, tables, (name, value, recipient) =>
            this.packet(name, value, { recipient }),
        )
        registerBulletRebounds(on, store, {
            isOnline: (id) => this.legacyMatchTeams.isOnline(id),
            connectionKey: (id) => this.legacyMatchTeams.connectionKey(id),
        })
        registerShortcuts(on)
        registerPhotoTemplates(on)
        registerChatCustomization(on)
        const playableRoster = registerPlayableEnemies(on, tables, store)
        registerWorldEvents(on, tables)
        registerFirstShare(on)
        this.activities = registerActivities(on, tables, {
            tourPolicy,
            cultRankReader: (state, id, activityId, now) => cultRankSnapshot(store, tables, state, id, activityId, now),
        })
        registerCultRank(on, tables, store, this.activities)
        this.activities.commonTimeSources.push(() => this.gacha.commonTimes())
        registerGrowup(on, this.activities)
        registerCultTrial(on, tables, this.activities)
        registerCultTrialQuery(on)
        registerKiboDuel(on, tables, protocol)
        registerEntrust(on, tables)
        registerJiyiPavillion(on)
        registerHomeHall(on)
        registerHomeMonument(on)
        registerStoryCampaign(on, tables)
        registerProfileQueries(on, tables, store)
        this.teamV2 = registerTeamV2(on, store, tables, {
            encodeNotice: (name, value, recipient) => this.packet(name, value, { recipient }),
        })
        registerPlayerCard(on, tables)
        registerSceneShowcase(on, tables)
        registerWorldObjects(on, tables)
        registerWorldObjectAoi(on, tables, playableRoster)
        registerWorldCombat(on)
        registerTransform(on, tables, store)
        registerWorldSearch(on, tables)
        on('TrackPetReq', trackPet)
        registerWorldCheckpoints(on, tables)
        registerAIControl(on)
        registerEcology(on, tables)
        registerRefreshLocks(on)
        registerMall(on, tables)
        registerNovicePack(on)
        registerPamiMail(on)
        registerSocialWheel(on)
        registerEscBackground(on)
        registerPetBoxOrder(on)
        registerCombat(on)
        registerPresentation(on)
        registerClientState(on, store)
        registerCollection(on)
        registerWorld(on)
        registerWorldDifficulty(on)
        registerStamina(on)
        registerMail(on)
        this.giftCodes = registerGiftCodes(on, store, giftCodeConfig)
        registerProgression(on)
        this.noviceTasks = registerNoviceTasks(on, tables)
        this.taskManualModel = this.noviceTasks ? 'novice' : 'journey'
        registerAchievements(on)
        registerBattlePass(on)
        registerJourney(on, { legacyWindow: this.taskManualModel === 'novice' })
        const taskHandlers = registerTasks(on, tables)
        this.finishPendingCharacterTask = taskHandlers.finishPendingCharacterTask
        this.recoverCompletedCampaignTasks = taskHandlers.recoverCompletedCampaignTasks
        registerStory(on, tables)
        registerItems(on, store)
        registerSnackBags(on)
        registerSoulStoryRecords(on)
        this.shops = registerShops(on, tables)
        registerHome(on, tables)
        registerWorldCollection(on)
        registerHomeDorm(on, tables)
        registerBuildingPlacement(on, tables)
        registerFarming(on, tables, this.homeAutomationPolicy?.farm)
        registerFarmWorkers(on, tables)
        registerProductionWorkers(on, tables)
        registerCanteen(on, tables)
        registerCooking(on, tables)
        registerTechnology(on, tables)
        registerProduction(on, tables)
        registerSimpleProduction(on, tables)
        registerHatching(on)
        registerHatchCards(on)
        registerRelease(on, tables)
    }
    preparePetChoiceState(state) {
        reconcilePetChoiceReceiptGroup(this.tables, state)
        prepareStarterPetChoice(this.tables, state)
    }
    clearSoloCampaignMembers(c) {
        // A solo scene's9567 also fills the client's global IsInMultiTeam map.
        // Never blank the roster of a real persisted lobby/party.
        if (this.legacyMatchTeams.membership(c.id) || this.teamV2.roomFor(c.id)) return false
        c.pushBefore('CSProtoMultiCampaignBaseInfoSync', {
            dungeon_id: 0,
            dungeon_scene_id: 0,
            player_list: [],
            player_attr_list: [],
            team_option_list: [],
            player_status_list: [],
        })
        return true
    }
    resetSoloArenaLobby(c) {
        if (this.legacyMatchTeams.roomFor(c.id) || this.teamV2.roomFor(c.id)) return false
        // Current TeamMatchDataBeh keeps these separately from9567. Empty
        // invite reason0 is a no-op in OnInviteSync; don't invent a cancellation.
        c.pushBefore('CSProtoTeamV2MatchNotify', {
            typ: 1,
            dungeon_system_id: 0,
            match_time: '0',
            succeed: false,
            reason: 1,
            match: { state: 0, timestamp: '0' },
        })
        c.pushBefore('CSProtoTeamV2TeamUpdateNotify', {
            reason: TeamV2Reason.LOGIN,
            team: {
                team_id: '0',
                typ: 1,
                captain: 0,
                member_list: [],
                state: 0,
                target: { dungeon_system_id: 0, dungeon_end_time: '0' },
                limit: { level: 0 },
                change_target: { dungeon_system_id: 0, dungeon_end_time: '0' },
                play: { map_id: 0, line_id: 0 },
            },
        })
        return true
    }
    appendScenePacketContext(session, state, target, value, meta, emit, now) {
        // Abyss primes and clears hero map elements before cutting scenes.
        // The command only changes the element cache on the previous proxy.
        if (value.cmd === 47 && value.map_info?.map_ele && !value.map_info.players && !value.map_info.objs) return
        if (
            value.cmd !== WORLD_MAP_CMD_QUIT &&
            !meta?.worldPoseOnly &&
            !meta?.worldObjectsOnly &&
            !meta?.audience &&
            (!meta?.recipient || meta.recipient === session.id) &&
            Number(value.map_id || value.map_info?.map_id || state.world.map_id) === state.world.map_id
        ) {
            const mode = sceneModePayload(this.tables, state)
            if (mode) target.push(this.packet('CSProtoSceneModeChange', mode, meta))
            const ready = {
                state,
                tables: this.tables,
                now,
                combatSnapshotStream: target,
                pushBefore: (key, data) => emit(target, key, data, meta),
            }
            if (state.sharedTeamRun && state.entrust?.run?.map_id === state.world.map_id) {
                const shared = {
                    id: session.id,
                    state,
                    tables: this.tables,
                    now,
                    combatSessionId: session.token,
                }
                this.teamV2.runs.ensureEncounter(shared)
                target.push(this.packet('CSProtoObjBattleInfoSync', this.teamV2.runs.encounterBattleInfo(shared), meta))
            } else {
                publishCombatEnemyActivations(ready)
                replayCombatEnemyTerminals(ready)
                if (value.cmd === WORLD_MAP_CMD_ENTER && value.map_info?.players?.length && emptySoloWorldBuffs(state))
                    target.push(this.packet('CSProtoWorldBuffSync', { forece_refresh: true }, meta))
            }
        }
    }
    packet(id, value = {}, meta = {}, plan) {
        const e = typeof id === 'number' ? this.protocol.byId.get(id) : this.protocol.byName.get(id)
        if (!e?.rsp) throw Error(`No response schema for ${id}`)
        if (e.name === 'CSProtoTaskSync' && value.tasks !== undefined)
            value = projectTaskHistory(
                (this.taskHistoryGraphs ??= new TaskGraphs(this.tables)),
                value,
                this.activities,
                this.clock(),
            )
        const wire = playerDataWire(e.rsp, value, { tables: this.tables, protocol: this.protocol }),
            planned = plan?.packet(e, wire, meta)
        if (planned) return planned
        return {
            id: e.id,
            payload: this.protocol.encode(e.rsp, wire),
            ...meta,
        }
    }
    appendActivitySystemUnlock(packets, state, id, now, plan) {
        if (!plan?.ids.includes(ACTIVITY_SYSTEM_ID)) return
        // Before 10600 the prepared bitmap still reports the activity system as
        // locked. Replace any stale directory instead of sending two snapshots.
        const pushBefore = (name, value) => {
            const p = this.packet(name, value)
            if (name === 'CSProtoActivitySync' || name === 'SCProtoNDayInfoSync')
                for (let i = packets.length - 1; i >= 0; i--)
                    if (packets[i].id === p.id && packets[i].recipient === p.recipient) packets.splice(i, 1)
            packets.push(p)
        }
        this.activities.notify({ state, tables: this.tables, now, id, pushBefore }, true)
        const added = this.activities.ensureGuideTasks(state, now)
        if (added.length) {
            const tasks = state.tasks.filter(
                (task) => added.includes(task.task_id) && taskVisibleAtLevel(this.tables, state, task),
            )
            if (tasks.length) pushBefore('CSProtoTaskSync', { tasks, new_task_ids: tasks.map((task) => task.task_id) })
        }
    }
    appendJourneySystemUnlock(packets, context, ids) {
        notifyJourneySystemUnlock(
            {
                ...context,
                pushBefore: (name, value) => {
                    const packet = this.packet(name, value)
                    // A full snapshot generated before10600 has stale locks.
                    // Keep only the final projection, after its system notice.
                    for (let i = packets.length - 1; i >= 0; i--)
                        if (packets[i].id === packet.id && packets[i].recipient === packet.recipient)
                            packets.splice(i, 1)
                    packets.push(packet)
                },
            },
            ids,
        )
    }
    arenaTime(now) {
        const ms = this.arenaClockMs ? this.arenaClockMs() : secondsToArenaMs(now)
        ensure(Number.isSafeInteger(ms) && ms >= 0, 'Invalid arena clock')
        return ms
    }
    trackArenaTick(session, requestId, packets) {
        // Hints only wake a cheap state check. They never prove an arena is
        // active, and are cleared by tickArena on pause/loading/scene changes.
        if ([9509, 9596, 9602].includes(requestId)) {
            session.npcArenaTick = true
            session.npcArenaWakeMs = 0
        }
        for (const packet of packets) {
            if (
                [11805, 11876].includes(packet.id) &&
                !packet.error &&
                (!packet.recipient || packet.recipient === session.id)
            ) {
                session.npcArenaTick = true
                session.npcArenaWakeMs = 0
            }
            if (
                packet.id !== 11800 ||
                !packet.payload ||
                packet.error ||
                (packet.recipient && packet.recipient !== session.id)
            )
                continue
            const status = this.protocol.decode(this.protocol.byId.get(11800).rsp, packet.payload).status
            session.npcArenaTick = [2, 3, 4, 5, 6, 7].includes(status)
            session.npcArenaWakeMs = 0
        }
    }
    canOverlapFlush(session, id) {
        const name = this.protocol.byId.get(id)?.name
        if (name === 'CSProtoPing' || name === 'CSProtoHeartbeat') return true
        if (!session.entered || this.teamV2.runs.routingVersion.get(session.id)?.run_id) return false
        if (this.store.layoutVersion === 5 && durableProgress.has(name)) return false
        if (this.store.requiresDrain(session.id) || this.store.deferredFull(session.id)) return false
        return deferredMessages.has(name) || fastCombatTelemetry.has(name) || fastCombatReplies.has(name)
    }
    dispatchAdminEdit(session, mutate) {
        ensure(
            session.entered && typeof mutate === 'function',
            'Administrative player session is unavailable',
            ErrorCode.InvalidArgument,
        )
        const entry = this.protocol.byName.get('CSProtoGMCommand')
        const frame = {
            id: entry.id,
            seq: 0,
            payload: this.protocol.encode(entry.req, { command: Buffer.from('help').toString('base64') }),
        }
        administrativeEdits.set(frame, (context) => {
            mutate(context)
            return {}
        })
        return this.dispatch(session, frame)
    }
    // Sends an online player everything that depends on opening times, in the
    // order of a login: the calendar comes before the caches that read it.
    refreshOpenings(session) {
        return this.dispatchAdminEdit(session, (context) => {
            context.pushBefore('CSProtoSyncCommonTimeConf', this.activities.commonTimes(context.now, context.state))
            context.pushBefore('CSProtoGachaData', this.gacha.snapshot(context.state))
            this.activities.notify(context, true)
            // Reschedule existing guides too. New acceptances are published by
            // the regular task observer after this edit.
            if (context.state.tasks?.some((task) => this.activities.guideByTask.has(task.task_id))) {
                const { tasks } = taskSnapshot(this.tables, context.state)
                const guides = tasks.filter((task) => this.activities.guideByTask.get(task.task_id))
                if (guides.length)
                    context.pushBefore('CSProtoTaskSync', {
                        tasks: guides,
                        trace_list: guides.filter((task) => task.client_trace).map((task) => task.task_id),
                    })
            }
        })
    }
    // `pause` lets a login give way to other players between its steps.
    dispatch(session, frame, commitOwner, pause) {
        if (
            this.equipmentCommand &&
            this.store.activeFlush &&
            this.transactionPolicies.get(frame.id)?.kernel === 'scene'
        )
            return this.dispatchOwnedRows(session, frame, commitOwner)
        const execute = () =>
            withCultRankSource(this.activities.cultRankReader, () =>
                withPetAcquisitionRequest(() =>
                    withCurrencySpendingRequest(() => this.dispatchRequest(session, frame, commitOwner, pause)),
                ),
            )
        // Login establishes identity inside the existing atomic route. Stateless
        // liveness probes never read player state and must not wait for disk.
        const name = this.protocol.byId.get(frame.id)?.name
        if (!session.id || name === 'CSProtoPing' || name === 'CSProtoHeartbeat') return execute()
        return this.requests.run(session.id, execute, session.entered ? commitOwner : undefined, {
            // A synchronous administrative audit lease cannot escape into a
            // later callback after Store.withCommitHook has released it.
            wait: !this.store.commitHook,
        })
    }
    dispatchOwnedRows(session, frame, commitOwner) {
        let acceptedAt
        const execute = (yieldRoute) => {
            const barrier = this.store.activeFlush
            if (
                yieldRoute &&
                barrier &&
                !this.store.commitHook &&
                this.transactionPolicies.get(frame.id)?.kernel &&
                (!this.canOverlapFlush(session, frame.id) || this.store.waitingForCommit(session.id))
            ) {
                acceptedAt ??= { now: this.clock() }
                acceptedAt.arenaNowMs ??= this.arenaTime(acceptedAt.now)
                return yieldRoute(barrier, () => execute(yieldRoute))
            }
            return withCultRankSource(this.activities.cultRankReader, () =>
                withPetAcquisitionRequest(() =>
                    withCurrencySpendingRequest(() =>
                        this.dispatchRequest(session, frame, commitOwner, undefined, acceptedAt),
                    ),
                ),
            )
        }
        // Login establishes identity inside the existing atomic route. Stateless
        // liveness probes never read player state and must not wait for disk.
        const name = this.protocol.byId.get(frame.id)?.name
        if (!session.id || name === 'CSProtoPing' || name === 'CSProtoHeartbeat') return execute()
        return this.requests.run(session.id, execute, session.entered ? commitOwner : undefined, {
            // A synchronous administrative audit lease cannot escape into a
            // later callback after Store.withCommitHook has released it.
            wait: !this.store.commitHook,
            suspend: !!this.transactionPolicies.get(frame.id)?.kernel,
        })
    }
    // 5101 invalidates client caches independently of which server ledger
    // rolls first. Encode before work, consume the deadline only on success.
    prepareDayChange(session, id, now, frame) {
        if (
            !(now >= session?.nextDayAt) ||
            !session.entered ||
            session.id !== id ||
            this.abyssTickOwners.get(id) !== session
        )
            return
        if (
            frame &&
            ['CSProtoPing', 'CSProtoHeartbeat', 'CSProtoEnterGame', 'CSProtoRenterGame', 'CSProtoLogin'].includes(
                this.protocol.byId.get(frame.id)?.name,
            )
        )
            return
        const notice = this.packet('CSProtoDayChanged', {})
        const next = this.activities.nextDayAt(now)
        return (packets) => {
            if (session.nextDayAt >= next || this.abyssTickOwners.get(id) !== session) return packets
            session.nextDayAt = next
            // A request may already rotate dailyActive before the timer can
            // settle other daily ledgers, such as combat and pet favor.
            session.calendarMaintenancePending = !!frame
            return [notice, ...packets]
        }
    }
    dispatchRequest(session, frame, commitOwner, pause, acceptedAt) {
        const now = acceptedAt?.now ?? this.clock()
        const rollover = this.prepareDayChange(session, session.id, now, frame)
        const packets = withGmBattleSession(this.tables, session, () =>
            this.dispatchRaw(session, frame, commitOwner, acceptedAt, pause, now),
        )
        if (packets?.then)
            return packets.then((result) => {
                const output = this.finishDispatch(session, frame, result)
                return rollover ? rollover(output) : output
            })
        const output = this.finishDispatch(session, frame, packets)
        return rollover ? rollover(output) : output
    }
    finishDispatch(session, frame, packets) {
        publishRequestProjections(session, packets)
        const entry = this.protocol.byId.get(frame.id)
        // Grid queries opt the current connection into the companion world pushes.
        if (entry?.name === 'CSProtoClientQueryGridObjs') session.worldGridActive = true
        if (entry?.name !== 'CSProtoPing' && entry?.name !== 'CSProtoHeartbeat') session.combatEnergyWakeMs = 0
        if (session.entered && ['CSProtoEnterGame', 'CSProtoRenterGame'].includes(entry?.name)) {
            if (entry.name === 'CSProtoEnterGame') {
                clearThrowTimers(session)
                session.requestProjections?.delete(lockProjection)
                delete session.worldGridActive
                delete session.shopSceneReady
                delete session.shopSwitchSent
                session.requestProjections?.delete(worldMapProjection)
            }
            this.abyssTickOwners.set(session.id, session)
        }
        const prepared = finishPreparedSync(this.protocol, session, packets, this.syncOptimization)
        // Map loading and the first grid request may arrive in either order.
        if (entry?.name === 'CSProtoMapLoadFinish') session.shopSceneReady = true
        if (!session.shopSwitchSent && session.shopSceneReady && session.worldGridActive) {
            const u32s = this.shops.catalog.closedShopGroups()
            if (u32s.length) (prepared ?? packets).push(this.packet('SCProtoShopSwitchSync', { u32s }))
            session.shopSwitchSent = true
        }
        if (prepared) return prepared
        if (!this.syncOptimization) return packets
        const taskId = ['CSProtoTaskClientCondAfter', 'CSProtoTaskClientAfter', 'CSProtoTaskAccept'].includes(
            entry?.name,
        )
            ? this.protocol.decode(entry.req, frame.payload).task_id
            : undefined
        return optimizeSyncPackets(this.protocol, session, packets, entry?.name, taskId)
    }
    dispatchRaw(session, frame, commitOwner, acceptedAt, pause, now = acceptedAt?.now ?? this.clock()) {
        const e = this.protocol.byId.get(frame.id)
        const arenaNowMs = acceptedAt?.arenaNowMs ?? this.arenaTime(now)
        setCurrencySpendingRequest(this.tables, now)
        if (!e) throw new GameError('Unknown message ID', ErrorCode.InvalidProtoID)
        const atomicSharedTelemetry =
            [
                'CSProtoSkillStart',
                'CSProtoSkillStop',
                'CSProtoCreateBullet',
                'CSProtoBulletActionChange',
                'CSProtoRescueObj',
                'CSProtoRescueCancel',
            ].includes(e.name) && !!this.teamV2.runs.routingVersion.get(session.id)?.run_id
        let r
        try {
            r = this.protocol.decode(e.req, frame.payload)
        } catch {
            throw new GameError('Malformed request', ErrorCode.InvalidPacket)
        }
        if (
            e.name === 'CSProtoStateUpdate' &&
            r.move_msg &&
            session.positionPushSeq !== undefined &&
            frame.pushSeq !== undefined
        ) {
            // A client can send another position between requesting a transfer
            // and seeing its destination. Compare wrapping uint32 push sequences.
            if ((frame.pushSeq - session.positionPushSeq) >>> 0 >= 0x80000000) return []
            delete session.positionPushSeq
        }
        const reply = (v) => this.packet(e.id, v, { seq: frame.seq, pushSeq: frame.pushSeq })
        if (e.name === 'CSProtoPing')
            return [reply({ time_zone: 8, time: now, time_msec: Date.now() % 1000, client_ts: r.client_ts || '0' })]
        if (e.name === 'CSProtoHeartbeat')
            return [
                reply({
                    client_time: r.client_time || {},
                    server_time: { time_zone: 8, time: String(now), time_usec: (Date.now() % 1000) * 1000 },
                }),
            ]
        if (['CSProtoLogin', 'CSProtoEnterGame', 'CSProtoRenterGame'].includes(e.name)) {
            session.petHandbookReportReady = false
            session.entryAttempt = {
                message_id: e.id,
                sequence: frame.seq,
                reconnect: !!r.reconnect,
                has_server_token: !!r.server_token,
            }
            ensure(!session.entered, 'Already entered game')
            ensure(!session.openId || session.openId === r.open_id, 'Account switch requires reconnect')
            // KCP clients retry a refused Login1001 on their other lines, so
            // maintenance and bans are only answered where the client can show them.
            const refusable = e.name !== 'CSProtoLogin'
            if (refusable && this.maintenance?.active(now))
                throw Object.assign(new GameError('Server is under maintenance', ErrorCode.KickByGM), {
                    notice: maintenanceNotice(this),
                })
            const a = this.store.login(
                r.open_id,
                (id, openId) => {
                    const state = seedPlayer(this.tables, id, openId, { mode: this.newAccountStarterProfile })
                    initializeFreshStoryClearProofState(state)
                    return state
                },
                { identityOnly: true },
            )
            const ban = refusable ? this.bans?.active(a.id, now) : null
            if (ban)
                throw Object.assign(new GameError('Account is banned', ErrorCode.Ban), {
                    notice: banNotice(this, a.id, ban),
                })
            session.id = a.id
            session.openId = r.open_id
            session.token = session.token || randomBytes(24).toString('hex')
            if (e.name === 'CSProtoLogin') {
                session.entered = false
                return [reply({ open_id: r.open_id, pid: a.id, guid: a.id, server_token: session.token })]
            }
            let resumeArena = false
            const enter = function* (state, transaction) {
                requireProductionWorkModel(state, this.productionWorkPolicy)
                enterHeroFoodSession(state, now, session.token)
                restoreWorldTimeProjection(state)
                ensurePlayerCardStandPlates(this.tables, state)
                migratePetGuidIdentity(this.tables, state, this.protocol)
                bootstrapStoryClearProofs(this.tables, state)
                bootstrapHomeWishlistIdentity(this.tables, state)
                reconcileTaskPackageScope(this.tables, state, now)
                resetWorldObjectAoiSession(state, session.token)
                advanceBulletSourceScope(state)
                suspendUnavailableTasks(this.tables, state, new TaskGraphs(this.tables))
                if (!transaction.staged) this.legacyMatchTeams.onLogin(session.id)
                const previousMapId = state.world.map_id
                delete state.world.mountActionLifecycle // A login never inherits prior-session exit authorization.
                restoreVehicleGuids(state)
                delete state.mountNoFoodRuntime
                delete state.world.eventRuntime // Re-authorize saved event admissions through a fresh10715 after scene load.
                // A full entry can reuse the same transport token. Unconfirmed
                // range signals belong to the prior scene execution, while
                // completed taskEvents remain durable task progress.
                delete state.taskRangeSignals
                delete state.taskNpcRangeReports
                // Preserve genuine retained deaths before scene repair can
                // replace an old combat map; the final snapshot is sent later.
                recoverBossFirstClears(this.tables, state, now)
                // The login sends the canonical active node. Do not replay a
                // completed node or retain a barrier from the previous client.
                delete state.pendingTaskStorySync
                delete state.taskLiveEditGuards // Retired callbacks are scoped to the previous connection.
                if (state.storyCampaign) delete state.storyCampaign.task_context_loaded_map
                yield
                repairPendingDuelEntry(state, now, this.tables)
                ensureHome(this.tables, state)
                ensureReputations(this.tables, state)
                // Activity access reads an existing permanent unlock ledger.
                // Prepare a changed directory before that consumer; fresh
                // profiles still initialize at the final cold-login snapshot.
                if (state.systemUnlockProgress !== undefined) this.systemUnlocks.prepare(state)
                const missingForms = missingMainHeroForms(this.tables, state)
                if (missingForms.length) grantRewards(this.tables, state, missingForms, 0, { now })
                this.activities.ensureGuideTasks(state, now)
                if (
                    !state.storyCampaign &&
                    !state.entrust?.run &&
                    !state.multiCampaign &&
                    !state.cultTrial &&
                    !state.abyssRun
                ) {
                    const point = this.activities.guideReturnPoint(state, now)
                    if (point) Object.assign(state.world, this.tables.position(point))
                }
                yield
                reconcileDuelAreaLevels(this.tables, state)
                unlockAutomaticTasks(this.tables, state, now)
                repairMainTaskTrace(this.tables, state)
                retirePlayerTransform(state)
                if (state.combat?.npcDuel) {
                    state.combat.npcDuel.entities_sent = false
                    delete state.kiboDuelLoadingCompleteAt
                }
                repairCharacterCreationMarker(state)
                restoreLegacyHomeFormation(state)
                repairMainHeroType(this.tables, state)
                suspendUnavailableHeroFormations(this.tables, state)
                prepareArenaLogin(this.tables, state, this.protocol)
                reconcileFormationPets(state)
                yield
                upgradeInventory(state)
                repairHeroAccessorySlots(this.tables, state)
                rebaseHistoricalWorldObjects(this.tables, state, now)
                repairSavedWorldRepairs(this.tables, state)
                reconcileSceneMountState(state, this.tables)
                yield
                this.preparePetChoiceState(state)
                recoverInterruptedFlyTravel(this.tables, state)
                restartUnprogressedPlayables(state)
                repairWorldVirtualStates(this.tables, state, state.world.map_id, now)
                yield
                settleSimpleProducts(this.tables, state, now)
                // Everything the home did while nobody was connected.
                ensureHomeFarmHouses(this.tables, state)
                rebaseCanteenFoodValues(this.tables, state)
                // Production owns the private satiety ledger. Farm and ranch
                // workers still listed there must show that integer before
                // labor reads it. Full production settlement stays later,
                // after the home repairs that it depends on.
                if (this.productionWorkPolicy) projectManagedPetSatiety(state)
                const automatic = this.settleTimedHome(state, now)
                yield
                if (!automatic.changed) {
                    settleRanches(this.tables, state, now, this.rng)
                    settleCollections(this.tables, state, now, this.rng)
                }
                prepareHomeTrading({ state, tables: this.tables, now, randomInt: this.rng }, { publish: false })
                recoverStoryCampaignClear({ state, tables: this.tables, now, pushBefore: () => {} })
                const recoveredParty =
                    e.name === 'CSProtoEnterGame' && !r.reconnect && state.storyCampaign?.status === 3
                        ? resumeWonTaskDungeon({
                              state,
                              tables: this.tables,
                              now,
                              arena_now_ms: arenaNowMs,
                              activityCatalog: this.activities,
                          })
                        : undefined
                recoverCachedTaskTimeEvent({ state, tables: this.tables, id: session.id, now })
                yield
                recoverMissingTaskItems(this.tables, new TaskGraphs(this.tables), state)
                refreshTaskProgress(this.tables, state)
                this.recoverCompletedCampaignTasks({
                    state,
                    tables: this.tables,
                    id: session.id,
                    now,
                    randomInt: this.rng,
                    push: () => {},
                    pushBefore: () => {},
                })
                yield
                ensureAppearance(this.tables, state)
                recoverRetiredAbyssRun(this.tables, state, now)
                prepareAbyssRotation(this.tables, state, now)
                const taskContext = { tables: this.tables, state, now, arena_now_ms: arenaNowMs }
                const taskMove = prepareTaskTransition(taskContext, true)
                expireSoloCampaign(this.tables, state, arenaNowMs)
                expireStoryWaves(state, arenaNowMs)
                ensureEntrustSceneObjects(this.tables, state, now)
                recoverSupersededStoryCampaign({
                    tables: this.tables,
                    state,
                    id: session.id,
                    now,
                    previousMapId,
                    randomInt: this.rng,
                    push: () => {},
                    pushBefore: () => {},
                })
                ensureStoryCampaignScene(this.tables, state, now)
                yield
                ensureCultTrialScene(this.tables, state, now, arenaNowMs)
                ensureAbyssScene(this.tables, state, now)
                if (state.abyssRun?.map_id === state.world.map_id) {
                    const run = state.abyssRun
                    if (run.phase === 'running' || run.phase === 'intro')
                        run.task_tags = abyssTaskTags(this.tables, run, now, false, arenaNowMs)
                    installAbyssFormation(state)
                }
                recordCultTrialResult(this.tables, state, now)
                ensureCultFormation(this.tables, this.activities, state, session.id)
                reconcileCultTrialPreparation(
                    { state, tables: this.tables, activityCatalog: this.activities, id: session.id, now },
                    { notify: false },
                )
                recoverInitialDungeonKills(this.tables, state)
                recoverOrphanCultPresentation(this.tables, state)
                refreshTaskProgress(this.tables, state)
                beginSceneTransition(state, previousMapId, now, 256)
                traceStoryCampaignTask(state)
                if (state.storyCampaign)
                    settleStoryCampaignScene({ state, tables: this.tables, id: session.id, now, push: () => {} })
                expireTaskTrialGroup(this.tables, state)
                restoreMixedTrialGroup(this.tables, state)
                // Login publishes the full battle snapshot below. 9151 replays live cooldowns.
                const destinationParty = taskMove?.party ?? recoveredParty
                if (destinationParty) restoreDungeonParty(taskContext, destinationParty, false)
                repairSoulEssenceStars(state)
                refundPendingCatchCards(state)
                syncCurrencyMirrors(state.player)
                yield
                syncLinkPower(this.tables, state)
                restoreMissingStamina(this.tables, state)
                repairPetProfiles(this.tables, state, now)
                refreshFightFavor(this.tables, state, now)
                repairCaptureCardOrigins(this.tables, state)
                yield
                repairPetCatalog(this.tables, state)
                repairPetModelBindings(this.tables, state)
                repairMountSelection(this.tables, state)
                if (state.mountFlightDefaultsVersion === undefined) {
                    if (isNormalStarterProfile(state)) initializeFlightMount(this.tables, state)
                    state.mountFlightDefaultsVersion = 1
                }
                ensureFlightUnlocked(this.tables, state, now)
                yield
                observeWorldPointExploration(this.tables, state, now)
                observeMapUnlockExploration(this.tables, state, now)
                observePetExploration(this.tables, state, now)
                observeCollectionExploration(this.tables, state, now)
                observeRegionalPlayableExploration(this.tables, state, now)
                yield
                observeRegionalPuzzleExploration(this.tables, state, now)
                observePhotoExploration(this.tables, state, now)
                upgradeSkillState(this.tables, state)
                initializePetSignatureUse(state)
                yield
                preparePetHandbook(this.tables, state, { force: true })
                takePetHandbookSync(state)
                upgradeEggState(state)
                ensureHome(this.tables, state)
                ensureHomeCanteens(this.tables, state)
                syncElementStorage(this.tables, state)
                prepareCropOutcomes(this.tables, state, this.rng)
                preparePerennialCrops(this.tables, state, now)
                yield
                prepareDnaTrees(this.tables, state, now)
                prepareFruitTreeStars(this.tables, state)
                ensureHomeDormitories(this.tables, state)
                syncDormResidents(state)
                dormTopics(this.tables, state, now)
                if (state.home.dormVisit && !activeDormVisit(this.tables, state)) delete state.home.dormVisit
                yield
                reconcileHomeBuildShortcuts(this.tables, state)
                reconcileHomeCropShortcuts(this.tables, state)
                const mealRevision = state.taskWorkFoodWitnessRevision ?? 0
                if (this.productionWorkPolicy) this.reviewProduction(state, now)
                else retimeProduction(this.tables, state, now)
                if (reconcileHomeAutomation(this.tables, state, now, this.homeAutomationPolicy))
                    if (this.productionWorkPolicy) this.reviewProduction(state, now, 'reconcile')
                if (this.productionWorkPolicy || (state.taskWorkFoodWitnessRevision ?? 0) !== mealRevision)
                    refreshTaskProgress(this.tables, state)
                yield
                retimeRanches(this.tables, state, now)
                retimeCollections(this.tables, state, now)
                if (!this.productionWorkPolicy) refreshProduction(state, now)
                refreshHomeWorkState(this.tables, state, now, session.token)
                for (const id of Object.keys(state.petCaptureResults ?? {})) {
                    if (!currentCaptureResult(state, id)) continue
                    const caught = state.combat?.entities?.[id]
                    if (caught?.captured === true) {
                        // No catch animation survives a login, so its actor is
                        // replayed as removed with the scene.
                        if (!caught.catch_finished) state.combat.entities[id] = { ...caught, catch_finished: true }
                        continue
                    }
                    // Clearing hatred settles energy before loginPackets resets the old clock.
                    // The full login snapshot below publishes the recovered state.
                    resetCombatEnergyClock(state)
                    retireCapturedEnemy(
                        {
                            state,
                            now,
                            tables: this.tables,
                            id: session.id,
                            combatSessionId: session.token,
                            arena_now_ms: arenaNowMs,
                            push: () => {},
                            pushBefore: () => {},
                        },
                        id,
                    )
                    state.combat.entities[id].catch_finished = true
                }
                yield
                const battle = [],
                    loginPetVitals = new Map()
                recoverBossFirstClears(this.tables, state, now)
                syncBattle(
                    { state, tables: this.tables, push: (name, value) => battle.push(this.packet(name, value)) },
                    { loginPetVitals, restorePetVitals: takeCapturedPetVitals(state, this.tables, now) },
                )
                //5009 is the gateway-to-GS alias,not an independent player entry.
                // Main entry packets and the source fact commit in this transaction.
                const freshLoginDay = e.name === 'CSProtoEnterGame' && recordLoginDay(this.tables, state, now)
                if (e.name === 'CSProtoEnterGame') {
                    recordActivityLoginDays(this.activities, state, now)
                }
                yield
                technologyPoints(this.tables, state)
                const entryPushes = [],
                    entryContext = {
                        id: session.id,
                        state,
                        now,
                        tables: this.tables,
                        combatSessionId: session.token,
                        editPlayer: transaction.editPlayer,
                        pushBefore: (name, value) => entryPushes.push(this.packet(name, value)),
                        pushTo: (recipient, name, value) => entryPushes.push(this.packet(name, value, { recipient })),
                    }
                if (freshLoginDay)
                    recordCrisisTrigger({ ...entryContext, randomInt: this.rng }, 12001, 1, { login: true })
                if (retainedScenePause(state)) acceptHeroFoodPause(entryContext)
                replayHeroFood(entryContext)
                settleFriendlyPetLife(entryContext, { enter: true })
                settlePetHandbookReports(this.tables, state)
                if (
                    !state.multiCampaign &&
                    !state.entrust?.run &&
                    !state.sharedTeamRun &&
                    !state.storyCampaign &&
                    !state.cultTrial &&
                    !state.abyssRun
                )
                    this.clearSoloCampaignMembers(entryContext)
                refreshPlayerShowcase(this.tables, state)
                yield
                const own = () => [
                    ...battle,
                    this.packet('SCProtoMedicineInfo', medicineCooldownPayload(state, now)),
                    ...personalBuffFrames(medicineDeliveryPayload({ state, now, tables: this.tables })).map((value) =>
                        this.packet('CSProtoWorldBuffSync', value),
                    ),
                    ...entryPushes,
                ]
                if (transaction.staged) {
                    const login = yield* this.loginStages(state, session, r, frame, e.id, loginPetVitals)
                    return { packets: login.packets, shared: login.shared, rest: own() }
                }
                const entryPackets = this.teamV2.runs.withSessionEntry(entryContext, () => [
                    ...this.loginPackets(state, session, r, frame, e.id, loginPetVitals),
                    ...own(),
                ])
                resumeArena = !!state.multiCampaign?.arena_status
                return entryPackets
            }.bind(this)
            // A full snapshot is not a lightweight replay. The current client
            // completes task recovery when the EnterGame response is received,
            // so all snapshots (especially9853) must already have been applied.
            const placeReply = (packets) => {
                if (e.name === 'CSProtoEnterGame' && r.reconnect) {
                    const index = packets.findIndex((packet) => packet.id === e.id && packet.seq === frame.seq)
                    ensure(index >= 0, 'Full reconnect entry response missing', ErrorCode.GameConfig)
                    packets.push(...packets.splice(index, 1))
                }
                return packets
            }
            if (pause)
                return this.stageEntry(session, e, enter, placeReply, now, pause).then(
                    (packets) =>
                        packets ??
                        withGmBattleSession(this.tables, session, () => this.dispatchRaw(session, frame, commitOwner)),
                )
            const packets = this.store.transact(
                session.id,
                e.id,
                (state, transaction) => complete(enter(state, transaction)),
                { managedRows: true },
            )
            session.entered = true
            session.homeMealStart = now
            session.abyssRotationWatch = abyssRotationWatch(this.tables, now)
            session.shopRefreshAt = this.shops.catalog.refreshCalendar(now).next
            session.nextDayAt = this.activities.nextDayAt(now)
            session.calendarMaintenancePending = false
            recordEntryWork(this, session, now)
            // Only arena or room restoration needs another detached save.
            const activeState = resumeArena ? this.store.load(session.id).state : undefined,
                campaign = activeState?.multiCampaign
            const team = this.legacyMatchTeams.loginSnapshot(session.id, activeState)
            if (team) packets.push(this.packet('CSProtoMatchTeamDataSync', team))
            if (campaign?.arena_status) {
                const mode = sceneModePayload(this.tables, activeState)
                if (mode) packets.push(this.packet('CSProtoSceneModeChange', mode))
                const { duel_id, arena_status, formation_slot, ...wire } = campaign
                const hero = arenaTrainer(
                    this.tables,
                    activeState,
                    this.tables.find('kibo_duel', duel_id),
                    selectedArenaGroup(activeState),
                )
                const name = Buffer.from(activeState.player.basic_info.name, 'base64').toString('utf8')
                packets.push(
                    this.packet('CSProtoKiboDuelFightingInfoSync', {
                        id: duel_id,
                        status: 2,
                        start_time: Number(wire.start_time),
                    }),
                )
                packets.push(this.packet('CSProtoMultiCampaignInfoSync', { camp: [wire] }))
                packets.push(this.packet('CSProtoCurMultiCampaignInfoSync', wire))
                if (hero) {
                    packets.push(
                        this.packet('CSProtoMultiCampaignBaseInfoSync', {
                            dungeon_id: wire.dungeon_id,
                            dungeon_scene_id: wire.dungeon_scene_id,
                            player_list: [currentMapMember(activeState, session.id, { hero })],
                            team_option_list: [{ player_id: session.id, stay: true }],
                            player_status_list: [{ player_id: session.id, status: 1 }],
                        }),
                    )
                    packets.push(
                        this.packet('CSProtoKiboDuelArenaPlayerBaseInfo', {
                            infos: [
                                {
                                    player_id: session.id,
                                    name,
                                    player_camp: 1,
                                    hero_guid: hero.guid,
                                    hero_conf_id: hero.conf_id,
                                },
                            ],
                        }),
                    )
                    const formation = selectedArenaGroup(activeState),
                        guids = formation?.pet_guids?.filter((p) => p.id !== '0').map((p) => p.guid)
                    if (guids?.length && guids.every(Boolean)) {
                        const selfAttributes = arenaAttributePayload(this.tables, activeState)
                        packets.push(
                            this.packet('SCProtoKiboDuelSingleInfoSync', {
                                player_id: session.id,
                                player_camp: 1,
                                dungeon_id: campaign.dungeon_id,
                                attr: arenaRosterAttributes(selfAttributes),
                                name,
                            }),
                        )
                        packets.push(this.packet('CSProtoKiboDuelAttrInfoSync', selfAttributes))
                        const hand = arenaEntryHand(activeState, guids)
                        packets.push(this.packet('SCProtoKiboDuelArenaCardInfoSync', hand))
                        if (activeState.kiboDuelFirstGuid)
                            packets.push(
                                this.packet('SCProtoKiboDuelArenaFirstInfoSync', {
                                    id: session.id,
                                    pet_guid: activeState.kiboDuelFirstGuid,
                                }),
                            )
                    }
                }
                if (activeState.combat?.npcDuel?.result) {
                    const statistics = npcArenaStatistics(activeState)
                    if (statistics.damage_record.length)
                        packets.push(this.packet('CSProtoKiboDuelStatsSync', statistics))
                    packets.push(
                        this.packet('SCProtoKiboDuelArenaScoreInfoSync', {
                            score_infos: [1, 2].map((camp) => ({
                                camp,
                                score: activeState.combat.npcDuel.scores[camp],
                            })),
                        }),
                    )
                    packets.push(this.packet('SCProtoKiboDuelArenaResultInfoSync', activeState.combat.npcDuel.result))
                }
                packets.push(
                    this.packet(
                        'SCProtoKiboDuelArenaInfoSync',
                        arenaEntryStatus({
                            state: activeState,
                            tables: this.tables,
                            now,
                            arena_now_ms: this.arenaTime(now),
                        }),
                    ),
                )
            }
            return placeReply(packets)
        }
        ensure(session.id, 'Login required', ErrorCode.HaveNotEnterGame)
        if (e.name === 'CSProtoCreatePlayer') {
            return this.store.transact(session.id, e.id, (state) => {
                requireProductionWorkModel(state, this.productionWorkPolicy)
                if (r.name) state.player.basic_info.name = textValue(r.name, 15)
                if (r.wardrobe_info) {
                    ensure([1, 2].includes(r.wardrobe_info.sex))
                    state.player.basic_info.wardrobe = r.wardrobe_info
                    state.player.basic_info.sex = r.wardrobe_info.sex
                }
                repairMainHeroType(this.tables, state)
                return this.loginPackets(state, session, r, frame, e.id)
            })
        }
        if (e.name === 'CSProtoLogout' || e.name === 'CSProtoOffline') {
            session.close = true
            return []
        }
        if (e.name === 'CSProtoRecycle') return [reply({})]
        const handler = administrativeEdits.get(frame) ?? this.handlers.get(e.id)
        if (!handler) throw new GameError(`Unsupported ${e.name}`, ErrorCode.InvalidProtoID)
        if (e.name === 'CSProtoLockWorldObjReq' || e.name === 'CSProtoUnLockWorldObjReq') {
            const packets = replyRefreshLock(this, session, e.name, handler, r, reply)
            if (packets) return packets
        }
        if (e.name === 'CSProtoWorldEcologyLockSync') return replyEcologyLocks(this, session, handler, r, now, reply)
        if (this.queryReadOptimization) {
            const packets = tryReadQuery(this, session, e, r, { now, reply, pushSeq: frame.pushSeq })
            if (packets !== null) return packets
        }
        // The handler declares its isolation policy; unconverted handlers and
        // legacy layouts retain the original transaction. Durability is a
        // separate option, never inferred merely from borrowing a local draft.
        const transactionPolicy = this.store.layoutVersion === 5 && this.transactionPolicies.get(e.id)
        const command = tryEquipmentCommand(
            this,
            session,
            e,
            frame,
            r,
            handler,
            transactionPolicy,
            now,
            arenaNowMs,
            commitOwner,
        )
        if (command !== undefined) return command
        if (this.equipmentCommand && (transactionPolicy?.kernel === 'scene' || e.name === 'CSProtoGamePause')) {
            const scene = trySceneCommand(this, session, e, frame, r, handler, now, arenaNowMs, commitOwner)
            if (scene !== undefined) return scene
        }
        // This local notification has no player-state or task side effects.
        // Keep the existing login guard, and bypass every ordinary observer/write.
        if (e.name === 'CSProtoSetNewerFlag') return [reply(invokeResourceHandler(handler, { id: session.id }, r))]
        if (e.name === 'CSProtoGetRankDetail')
            return this.store.read(session.id, (state) => {
                const packets = []
                invokeResourceHandler(
                    handler,
                    {
                        id: session.id,
                        state,
                        now,
                        tables: this.tables,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    },
                    r,
                )
                return packets
            })
        if (e.name === 'CSProtoGetQuestionLink') {
            ensure(session.entered, 'Enter game before requesting mail links', ErrorCode.HaveNotEnterGame)
            return this.store.read(session.id, (state) => [
                reply(invokeResourceHandler(handler, { state, now, tables: this.tables }, r)),
            ])
        }
        if (e.name === 'CSProtoChatGetShieldList') return [reply(invokeResourceHandler(handler, { id: session.id }, r))]
        if (e.name === 'CSProtoChatInfoSync' || e.name === 'CSProtoChatSyncNew')
            return this.store.read(session.id, (state) => [
                reply(invokeResourceHandler(handler, { id: session.id, state }, r)),
            ])
        if (e.name === 'CSProtoTitleGetList')
            return [reply(invokeResourceHandler(handler, { id: session.id, tables: this.tables }, r))]
        // Ordinary no-lens scans need the admitted actors and attempt history
        // only. As in the live 11030 exchange, ACK precedes the 11031 notice.
        if (e.name === 'CSProtoGetCatchPetInfo' && r.reason === 1 && !r.pet_len_id) {
            const scan = this.store.read(session.id, (state) =>
                invokeResourceHandler(
                    handler,
                    {
                        id: session.id,
                        state,
                        tables: this.tables,
                        now,
                        combatSessionId: session.token,
                        rebornDoors: this.rebornDoors,
                        readWildScan: true,
                    },
                    r,
                ),
            )
            if (scan !== null)
                return [reply({}), this.packet('CSProtoSyncCatchPetInfo', scan, { pushSeq: frame.pushSeq })]
        }
        if (e.name === 'CSProtoWorldObjSearch' || e.name === 'CSProtoKiboCatchProbability')
            return this.store.read(session.id, (state) => [
                reply(
                    invokeResourceHandler(
                        handler,
                        {
                            id: session.id,
                            state,
                            tables: this.tables,
                            now,
                            combatSessionId: session.token,
                            rebornDoors: this.rebornDoors,
                        },
                        r,
                    ),
                ),
            ])
        if (e.name === 'CSProtoTrackPetReq')
            return this.store.read(session.id, (state) => {
                const after = []
                const response = invokeResourceHandler(
                    handler,
                    {
                        state,
                        tables: this.tables,
                        now,
                        push: (name, value) => after.push(this.packet(name, value, { pushSeq: frame.pushSeq })),
                    },
                    r,
                )
                return [reply(response), ...after]
            })
        if (e.name === 'CSProtoSaveEscBackgroundInfo')
            return this.store.read(session.id, (base) => {
                const state = { ...base },
                    before = []
                const response = invokeResourceHandler(
                    handler,
                    { state, tables: this.tables, pushBefore: (name, value) => before.push(this.packet(name, value)) },
                    r,
                )
                // Construct every wire packet before publishing the small private draft.
                const packets = [...before, reply(response)]
                if (JSON.stringify(state.escBackground) === JSON.stringify(base.escBackground)) return packets
                return this.store.transact(
                    session.id,
                    e.id,
                    (draft) => {
                        draft.escBackground = state.escBackground
                        return packets
                    },
                    { defer: true, fork: (current) => ({ ...current }) },
                )
            })
        if (e.name === 'CSProtoSelectEmoticons')
            return this.store.read(session.id, (state) => {
                const before = [],
                    after = []
                const response = invokeResourceHandler(
                    handler,
                    {
                        id: session.id,
                        state,
                        tables: this.tables,
                        pushBefore: (name, value) => before.push(this.packet(name, value)),
                        broadcast: (audience, name, value) =>
                            after.push(
                                this.packet(
                                    name,
                                    value,
                                    sceneAudienceMetadata(this.tables, state, session.id, audience),
                                ),
                            ),
                    },
                    r,
                )
                return [...before, reply(response), ...after]
            })
        if (e.name === 'CSProtoWorldMapExtraStatus') {
            const response = invokeResourceHandler(
                handler,
                {
                    now,
                    setExtraStatus: (value) => {
                        session.worldExtraStatus = value
                    },
                },
                r,
            )
            return [reply(response)]
        }
        if (clientAIReports.has(e.name)) {
            session.aiControl = this.store.read(
                session.id,
                (state) =>
                    invokeResourceHandler(
                        handler,
                        { id: session.id, tables: this.tables, state, aiControl: session.aiControl },
                        r,
                    ),
                { cacheKey: session },
            )
            return []
        }
        if (
            e.name === 'CSProtoMonsterSceneChange' &&
            this.store.read(session.id, (state) => monsterSceneChangeUpdates(this.tables, state, r).length === 0)
        )
            return []
        if (e.name === 'CSProtoShortcutKeySet')
            return this.store.transact(
                session.id,
                e.id,
                (state) => {
                    const packets = []
                    invokeResourceHandler(
                        handler,
                        { state, now, pushBefore: (name, value) => packets.push(this.packet(name, value)) },
                        r,
                    )
                    return packets
                },
                { defer: true, fork: (base) => ({ ...base }) },
            )
        if (e.name === 'CSProtoStaminaSync') {
            const token = this.store.readCacheToken(session.id)
            const cache =
                session.staminaSyncCache?.token === token
                    ? session.staminaSyncCache
                    : {
                          token,
                          state: this.store.read(session.id, (state) => staminaCacheSnapshot(state)),
                      }
            if (!staminaSyncDue(this.tables, cache.state, now)) {
                const packets = [
                    this.packet('CSProtoSyncPlayerData', { attr_infos: { attrs: staminaAttributes(cache.state) } }),
                    reply({}),
                ]
                session.staminaSyncCache = cache
                return packets
            }
            let snapshot
            const packets = this.store.transact(
                session.id,
                e.id,
                (state) => {
                    const before = []
                    const response = invokeResourceHandler(
                        handler,
                        {
                            id: session.id,
                            state,
                            tables: this.tables,
                            now,
                            pushBefore: (name, value) => before.push(this.packet(name, value)),
                        },
                        r,
                    )
                    const packets = [...before, reply(response)]
                    snapshot = staminaCacheSnapshot(state)
                    return packets
                },
                { defer: true, fork: forkStaminaState },
            )
            session.staminaSyncCache = { token: this.store.readCacheToken(session.id), state: snapshot }
            return packets
        }
        if (
            e.name === 'CSProtoPresentationMsgs' ||
            e.name === 'CSProtoSkillTimelinePosInfo' ||
            e.name === 'CSProtoAddBulletBattleLinkNode'
        )
            return this.store.read(session.id, (state) => {
                const packets = []
                invokeResourceHandler(
                    handler,
                    {
                        id: session.id,
                        state,
                        tables: this.tables,
                        combatSessionId: session.token,
                        ...(state.sharedTeamRun ? { sharedTeamRuns: this.teamV2.runs } : {}),
                        broadcast: (audience, name, value) =>
                            packets.push(
                                this.packet(
                                    name,
                                    value,
                                    sceneAudienceMetadata(this.tables, state, session.id, audience),
                                ),
                            ),
                    },
                    r,
                )
                return packets
            })
        if (fastCombatTelemetry.has(e.name) || fastCombatReplies.has(e.name) || e.name === 'CSProtoStateUpdate')
            return this.store.transact(
                session.id,
                e.id,
                (state, transaction, original) => {
                    const before = [],
                        after = []
                    const petLifeEvent = ['CSProtoReviveHero', 'CSProtoRescueObj', 'CSProtoRescueCancel'].includes(
                        e.name,
                    )
                    const mountEvent = e.name === 'CSProtoWorldMapPlayerPlayerAction',
                        petRevision = state.petRevision ?? 0,
                        hungryRevision = state.mountNoFoodProgress?.revision ?? 0
                    const context = {
                        id: session.id,
                        editPlayer: transaction?.editPlayer,
                        connectionKey: session.token,
                        ...(e.name === 'CSProtoReportSKillVector3' ||
                        e.name === 'CSProtoHatredResetToHomeSync' ||
                        petLifeEvent ||
                        mountEvent
                            ? { combatSessionId: session.token }
                            : {}),
                        ...(state.sharedTeamRun
                            ? { combatSessionId: session.token, sharedTeamRuns: this.teamV2.runs }
                            : {}),
                        requestKey: frame.seq ? session.token + ':' + frame.id + ':' + frame.seq : null,
                        requestSequence: frame.seq,
                        state,
                        now,
                        arena_now_ms: arenaNowMs,
                        randomInt: this.rng,
                        tables: this.tables,
                        activityCatalog: this.activities,
                        pushBefore: (name, value) => {
                            if (name === 'CSProtoWorldBuffSync') preparePersonalBuffPacket(state, this.tables, value)
                            before.push(this.packet(name, value))
                        },
                        push: (name, value) => {
                            if (name === 'CSProtoWorldBuffSync') preparePersonalBuffPacket(state, this.tables, value)
                            after.push(this.packet(name, value, { pushSeq: frame.pushSeq }))
                        },
                        pushTo: (recipient, name, value) => after.push(this.packet(name, value, { recipient })),
                        broadcast: (audience, name, value) =>
                            after.push(
                                this.packet(
                                    name,
                                    value,
                                    sceneAudienceMetadata(this.tables, state, session.id, audience, this.teamV2.runs),
                                ),
                            ),
                    }
                    // Fast skill, relation and revive requests bypass the
                    // ordinary member observer. Movement does not settle SP.
                    const memberBefore = petLifeEvent || settlesFastEnergy(e.name) ? soloMemberBefore(state) : undefined
                    reconcileMedicine(context)
                    if (petLifeEvent) settleFriendlyPetLife(context)
                    if (mountEvent) observeMountNoFood(context)
                    const response = invokeResourceHandler(handler, context, r)
                    if (mountEvent) {
                        observeMountNoFood(context)
                        if ((state.mountNoFoodProgress?.revision ?? 0) !== hungryRevision)
                            notifyConditionAchievements(context, 'mount-no-food')
                        if ((state.petRevision ?? 0) !== petRevision) {
                            const pet = context.mountSpeedChanged ?? petByGuid(state, state.world.mount)
                            if (context.mountSpeedChanged) publishMountSpeed(context, pet)
                            if (pet)
                                before.unshift(
                                    this.packet(
                                        'CSProtoPetInfoSync',
                                        petSyncPresentation(this.tables, state, { pet_infos: { pets: [pet] } }),
                                    ),
                                )
                        }
                    }
                    if (petLifeEvent) settleFriendlyPetLife(context)
                    if (memberBefore) publishSoloMemberChange(context, memberBefore)
                    if ((state.petRevision ?? 0) !== petRevision) markAchievementSource(state, 'pet-roster')
                    syncMedicineExpiry(context)
                    const cleanup = personalBuffFrames(takeMedicineCleanupPayload(state)).map((value) =>
                        this.packet('CSProtoWorldBuffSync', value),
                    )
                    const packets = [
                        ...cleanup,
                        ...before,
                        ...(fastCombatReplies.has(e.name) ? [reply(response)] : []),
                        ...after,
                    ]
                    if (e.name === 'CSProtoStateUpdate' && this.equipmentCommand && !atomicSharedTelemetry) {
                        const prior = session.requestObservation
                        const observed =
                            prior?.tables === this.tables &&
                            prior.owner === session.id &&
                            prior.connection === session.token &&
                            prior.token === this.store.readCacheToken(session.id)
                        return retainRequestObservation(
                            this,
                            session,
                            packets,
                            observed && movementOnly(state, original) ? prior : undefined,
                            { path: 'movement', adapter: 'native', observers: {}, heroes: 0, pets: 0 },
                        )
                    }
                    return packets
                },
                mountActionPersistence({
                    commitOwner,
                    defer: !atomicSharedTelemetry,
                    movementOnly: e.name === 'CSProtoStateUpdate' ? movementOnly : undefined,
                    skipUnchanged: atomicSharedTelemetry,
                    persistWhen:
                        this.store.layoutVersion === 5 && e.name === 'CSProtoStateUpdate'
                            ? taskProgressChanged
                            : e.name === 'CSProtoSkillStart'
                              ? (draft, base) =>
                                    (draft.petSkillWindowProgress?.noticeRevision ?? 0) !==
                                        (base.petSkillWindowProgress?.noticeRevision ?? 0) ||
                                    (draft.characterSkillUseProgress?.noticeRevision ?? 0) !==
                                        (base.characterSkillUseProgress?.noticeRevision ?? 0) ||
                                    (draft.cathbelleReleaseProgress?.noticeRevision ?? 0) !==
                                        (base.cathbelleReleaseProgress?.noticeRevision ?? 0) ||
                                    (draft.peipeiReleaseProgress?.noticeRevision ?? 0) !==
                                        (base.peipeiReleaseProgress?.noticeRevision ?? 0)
                              : e.name === 'CSProtoCreateBullet'
                                ? (draft, base) =>
                                      (draft.mittySpawnProgress?.noticeRevision ?? 0) !==
                                      (base.mittySpawnProgress?.noticeRevision ?? 0)
                                : e.name === 'CSProtoPerfectDefense'
                                  ? (draft, base) =>
                                        (draft.parryProgress?.milestoneRevision ?? 0) !==
                                        (base.parryProgress?.milestoneRevision ?? 0)
                                  : ['CSProtoObjHatredIncSync', 'CSProtoPlayerHatredIncSync'].includes(e.name)
                                    ? (draft, base) =>
                                          draft.petHandbook !== base.petHandbook ||
                                          (draft.petCombatSpeciesProgress?.revision ?? 0) !==
                                              (base.petCombatSpeciesProgress?.revision ?? 0)
                                    : undefined,
                    fork: (base) =>
                        forkAchievementSources(
                            base,
                            ['CSProtoStateUpdate', 'CSProtoWorldMapPlayerPlayerAction'].includes(e.name)
                                ? forkMovement(base, r)
                                : forkFastCombat(base, e.name, r),
                        ),
                }),
            )
        const creating = creationRequestNames.has(e.name)
        const presence = presenceRequestNames.has(e.name)
        const ecology = e.name === 'CSProtoWorldEcologyReset'
        const sceneLoaded = e.name === 'CSProtoMapLoadFinish'
        const observation = presence || ecology ? sceneObservation(this, session, now, arenaNowMs, presence) : undefined
        const summonNotice = e.name === 'CSProtoCreateSummon' || e.name === 'CSProtoRemoveSummon'
        const soloNotice = summonNotice || e.name === 'CSProtoSwitchGroupControlEnd'
        const pendingSolo = this.store.layoutVersion !== 5 && soloNotice && this.store.pending.get(session.id)?.state
        const combatNotice =
            !!pendingSolo &&
            !pendingSolo.sharedTeamRun &&
            !pendingSolo.combat?.npcDuel &&
            !this.teamV2.runs.routingVersion.get(session.id)?.run_id &&
            !this.store.commitHook
        const battleTeamRead =
            e.name === 'CSProtoBattleInfoReduce' && deferredMessages.has(e.name)
                ? this.teamV2.readBattleRouting(session.id)
                : undefined
        let projections,
            attempted = false
        return this.store.transact(
            session.id,
            e.id,
            (state, transaction, published) => {
                // A battle report is expanded in place, so a redone one starts
                // again from the bytes the client sent.
                if (attempted) {
                    r = this.protocol.decode(e.req, frame.payload)
                    projections = undefined
                }
                attempted = true
                repairEmptyCampaignRuntime(state)
                const stageProjection = (key, value) =>
                    (projections ??= new RequestProjections(this, session, now)).set(key, value)
                const syncPlan =
                    this.syncOptimization &&
                    transactionPolicy?.planSync &&
                    !this.store.commitHook &&
                    !deferredMessages.has(e.name) &&
                    !combatNotice
                        ? new SyncPlan(this.protocol, session)
                        : null
                const battleReport = e.name === 'CSProtoBattleInfoReduce'
                const previousMount = !battleReport && readDraftBranch(state, 'world')?.mount
                const priorJourney = journeyVisibility(state)
                const resident =
                    battleReport && published && this.store.layoutVersion === 5
                        ? battleResident(session, state, published)
                        : undefined
                const homeRevision = state.homeRevision || 0
                const petRevision = state.petRevision || 0
                // Transaction-local presentation only. A retry, failed encode
                // or login catch-up cannot carry these notices to another pass.
                let meals
                const statePacket = (name, value, meta = {}) => {
                    if (name === 'CSProtoOnlineModeChange' && this.protocol.retiredNames.has(name)) {
                        const mode = sceneModePayload(this.tables, state, { multiplayer: [2, 4].includes(value.mode) })
                        return mode ? this.packet('CSProtoSceneModeChange', mode, meta) : null
                    }
                    if (name === 'CSProtoMailSync' && this.protocol.retiredNames.has(name)) {
                        const delta = mailboxLegacyPush(this.tables, state, now)
                        return delta ? this.packet('SCProtoMailboxDelta', delta, meta) : null
                    }
                    if (name === 'CSProtoWorldBuffSync') preparePersonalBuffPacket(state, this.tables, value)
                    if (name === 'CSProtoPetInfoSync')
                        value = petSyncPresentation(this.tables, state, value, syncPlan ? undefined : this.protocol, {
                            profilesOnly: !!value?.pet_infos?.pets && !value.record_pets,
                        })
                    if (name === 'CSProtoSyncPlayerData' && value) {
                        if (value === state.player) {
                            syncCurrencyMirrors(value)
                            value = playerHeader(value)
                        }
                        if (!meta.audience && (!meta.recipient || meta.recipient === session.id))
                            value = systemUnlockPlayerPacket(state, value)
                        value = projectCurrentHeroes(this.tables, state, value)
                        syncCurrencyMirrors(state.player)
                        const { sbag_infos, soulessence_infos, ...other } = value
                        value = {
                            ...other,
                        }
                        if (!Object.keys(value).length) return null
                    }
                    return this.packet(name, value, meta, syncPlan)
                }
                let ndaySourceChanged = false,
                    taskVisibilityChanged = false,
                    cardPointsChanged = false
                const emit = (target, name, value, meta) => {
                    if (name === 'CSProtoTaskSync') taskVisibilityChanged = true
                    if (name === 'CSProtoAchievementFinishNotice') cardPointsChanged = true
                    if (
                        name === 'CSProtoTeachInfoSync' ||
                        name === 'SCProtoKiboDuelArenaResultInfoSync' ||
                        name === 'SCProtoAbyssLevelInfoUpdate' ||
                        name === 'CSProtoAbyssDungeonEndSync' ||
                        name === 'CSProtoEntrustInfoSync'
                    )
                        ndaySourceChanged = true
                    // Same-scene pose/object deltas do not replay mode or encounters.
                    // Keep this publishing option out of the delivery envelope.
                    const { worldPoseOnly, worldObjectsOnly, ...packetMeta } = meta ?? {}
                    if (
                        name === 'CSProtoWorldMapSync' &&
                        value.cmd === 19 &&
                        !state.sharedTeamRun &&
                        value.map_info?.players?.some(
                            (player) => player.player_id === session.id && player.move?.at(-1)?.move_status === 1,
                        )
                    )
                        packetMeta.positionTransfer = true
                    const p = statePacket(name, value, packetMeta)
                    if (p) target.push(p)
                    if (name === 'CSProtoWorldMapSync')
                        this.appendScenePacketContext(session, state, target, value, meta, emit, now)
                }
                const before = []
                const pushes = []
                const context = {
                    id: session.id,
                    // Planned messages are compared before they are encoded.
                    protocol: syncPlan ? undefined : this.protocol,
                    // Persisted arena formations use the codec even with planned replies.
                    presetCodec: this.protocol,
                    stageProjection,
                    readProjection: (key) => projections?.get(key) ?? session.requestProjections?.get(key),
                    combatSnapshotsHandled: true,
                    refreshLocks: session.refreshLocks,
                    worldGridActive: session.worldGridActive,
                    battleResident: resident,
                    decodedBattleReport: battleReport && !state.sharedTeamRun ? r : undefined,
                    rebornDoors: this.rebornDoors,
                    editPlayer: transaction?.editPlayer,
                    previousMapId: state.world.map_id,
                    combatSessionId: session.token,
                    sharedTeamRuns: this.teamV2.runs,
                    requestKey: frame.seq ? session.token + ':' + frame.id + ':' + frame.seq : null,
                    requestSequence: frame.seq,
                    receivedAtMs: session.receivedAtMs ?? arenaNowMs,
                    activityCatalog: this.activities,
                    homeAutomationPolicy: this.homeAutomationPolicy,
                    state,
                    now,
                    arena_now_ms: arenaNowMs,
                    randomInt: this.rng,
                    tables: this.tables,
                    pushTo: (recipient, name, value) => pushes.push(this.packet(name, value, { recipient })),
                    ...(this.mutationSourceRuntime
                        ? {
                              mutationSourceRuntime: this.mutationSourceRuntime,
                              allocateMutationSourceClaim: () => {
                                  try {
                                      return String(this.store.nextSequence('mutation-source-paid-claim:' + session.id))
                                  } catch (error) {
                                      if (error?.message === 'Sequence exhausted')
                                          ensure(false, 'Mutation paid-claim identity exhausted', ErrorCode.GameConfig)
                                      throw error
                                  }
                              },
                          }
                        : {}),
                    broadcast: (audience, name, value) =>
                        pushes.push(
                            this.packet(
                                name,
                                value,
                                sceneAudienceMetadata(this.tables, state, session.id, audience, this.teamV2.runs),
                            ),
                        ),
                    pushBefore: Object.assign((name, value) => emit(before, name, value), {
                        combatSnapshotStream: before,
                    }),
                    pushWorldPosition: (value) => {
                        delete state.mountNoFoodRuntime
                        emit(before, 'CSProtoWorldMapSync', value, { worldPoseOnly: true })
                    },
                    pushWorldObjects: (value, { before: beforeReply = false } = {}) =>
                        emit(beforeReply ? before : pushes, 'CSProtoWorldMapSync', value, { worldObjectsOnly: true }),
                    push: Object.assign((name, value) => emit(pushes, name, value, { pushSeq: frame.pushSeq }), {
                        combatSnapshotStream: pushes,
                    }),
                    reconcileProductionWork: this.productionWorkPolicy
                        ? () =>
                              this.reviewProduction(
                                  state,
                                  now,
                                  'reconcile',
                                  { home: homeRevision, pet: petRevision },
                                  (meals ??= new Map()),
                              )
                        : undefined,
                }
                bindCurrencySpendingContext(context)
                context.clearSoloCampaignMembers = () => this.clearSoloCampaignMembers(context)
                context.resetSoloArenaLobby = () => this.resetSoloArenaLobby(context)
                if (transaction?.observed) {
                    // World visibility and actor admission can change even in
                    // the same second. Always run those parts in wire order.
                    if (creating) prepareWorldAppearance(context)
                    const response = invokeResourceHandler(handler, context, r)
                    publishWorldBossDaily(context)
                    refreshWorldBossRespawns(context)
                    this.teamV2.observe(context, battleTeamRead)
                    refreshRandomHabitats(context)
                    refreshWorldEnemyRespawns(context, { checkBlocked: true })
                    prepareWeeklyRareKibo(context)
                    const packets = [...before, reply(response || {}), ...pushes]
                    return syncPlan ? syncPlan.finish(packets, e.name) : packets
                }
                // Ordinary observers also touch production. Reuse the loaded
                // draft even after failed EnterGame. Only a missing model and
                // absent ledger need an orphan-epoch scan; existing ledgers use
                // a constant-time envelope check. Combat/movement stay outside.
                if (!battleReport)
                    requireProductionWorkModel(state, this.productionWorkPolicy, !this.productionWorkPolicy)
                const snapshot = assetsBefore.get(state)
                const original = snapshot?.player
                const saddlesBefore = battleReport ? null : readDraftField(state, 'mountSaddles')
                const ownedSaddlesBefore = battleReport
                    ? null
                    : (saddlesBefore ?? ownedMountSaddles(this.tables, state))
                const booksBefore = readDraftField(state, 'readingBooks')
                // Checks that found nothing to do wait for a change of what they read.
                const source = transaction?.source ?? published,
                    watch =
                        !battleReport && source && this.store.layoutVersion === 5
                            ? requestWatch(this, session, source)
                            : undefined,
                    check = (key, observe, clock) =>
                        watch ? watch.check(key, context, observe, clock) : observe(context)
                const activeTime = (at) => activePeriod(this.tables, at),
                    journeyTime = (at) => journeyPeriod(this.tables, at),
                    guideTime = (at) => this.activities.guidePeriod(at),
                    battlePassTime = (at) => battlePassPeriod(this.tables, at)
                // A report starts from an unmodified copy of the published player.
                const basicBefore = resident ? null : JSON.stringify(readDraftField(state.player, 'basic_info')),
                    attrsBefore = resident ? null : JSON.stringify(readDraftField(state.player, 'attr_infos'))
                // Repair a stale level-derived link power before pet validators
                // consume it; the existing attribute delta publishes the change.
                const linkPower = (view) => syncLinkPower(this.tables, view),
                    settleLinkPower = () =>
                        watch
                            ? check('link-power', (c) => linkPower(c.state))
                            : observeSettled(resident, 'link-power', state, linkPower)
                settleLinkPower()
                let essenceBefore, borrowedSouls, bagBefore
                if (original) prepareBattleAssets(state, original)
                else {
                    const souls = readDraftField(state.player, 'soulessence_infos')
                    if (Object.isFrozen(souls) && Object.isFrozen(souls.soulessences)) {
                        borrowedSouls = souls
                        if (!validatedSouls.has(souls.soulessences)) {
                            if (souls.soulessences.some((item) => item.advance === undefined || item.advance === 0))
                                repairSoulEssenceStars(state)
                            else validatedSouls.add(souls.soulessences)
                        }
                    } else {
                        essenceBefore = JSON.stringify(souls)
                        repairSoulEssenceStars(state)
                    }
                    const bag = readBag(state.player)
                    bagBefore = inventoryBefore(bag)
                    upgradeInventory(state, bag.items)
                }
                const heroCountBefore = heroView(state).length
                const petIdsBefore = priorIds(petView(state))
                const eggIdsBefore = priorIds(readDraftField(state, 'petEggs') || [])
                const ornamentIdsBefore = priorIds(readDraftField(state, 'ornaments') || [])
                const petSkinRevision = state.petSkinRevision ?? 0
                const vehicleRevision = state.vehicleRevision ?? 0
                const worldPointRewardRevision = state.worldPointRewardRevision ?? 0
                const explorationKillRevision = state.explorationKillRevision ?? 0
                const progressBefore = battleReport ? battleProgress(state) : undefined
                const memberBefore = soloMemberBefore(state)
                const eliteBefore = readDraftField(state, 'dailyActive')?.eliteDefeatsOrCaptures
                const appearanceRevision = state.appearanceRevision ?? 0
                // Awarding cosmetics replaces these roots. Borrow without cloning or scanning.
                const previousClothes = readDraftField(state, 'unlockedClothes')
                const previousSkins = readDraftField(state, 'unlockedHeroSkins')
                const handbookBonusesBefore = readDraftField(state, 'petHandbookBonuses')
                // Combat producers replace the pass root only when recording
                // progress. Leave unrelated damage reports off the task path.
                const combatPassBefore = battleReport && readDraftField(state, 'battlePass')
                const petViewBefore = battleReport ? null : hiddenTaskPetGuids(this.tables, state).join(',')
                const acquisitionBefore =
                    this.syncOptimization &&
                    session.entered &&
                    !petViewBefore &&
                    (e.name === 'CSProtoProductFinish' || e.name === 'CSProtoCatchPet')
                        ? acquisitionBaseline(this.tables, state, session)
                        : undefined
                const playerLevelBefore = readDraftField(state.player, 'basic_info').lv
                const taskItemRevision = state.taskItemRevision ?? 0
                const homeBuildIdsBefore = priorIds((state.home && readDraftField(state.home, 'builds')) || [])
                const homeWishIdsBefore = priorIds((state.home && readDraftField(state.home, 'wishlist')) || [], 'uid')
                const workTaskRevision = state.taskWorkFoodWitnessRevision ?? 0
                const eggRevision = state.eggRevision || 0
                const ornamentRevision = state.ornamentRevision || 0
                const cardRevision = state.playerCardRevision || 0
                const cardBefore = readDraftField(state, 'playerCardItems')
                const reputationRevision = state.reputationRevision ?? 0
                const household = !battleReport && !observation?.householdReady
                if (transactionPolicy?.equipmentAttributes)
                    context.equipmentAttributeSources = {
                        home: homeRevision,
                        pet: petRevision,
                        vehicle: vehicleRevision,
                        map: context.previousMapId,
                        handbook: handbookBonusesBefore,
                    }
                if (!battleReport) {
                    const expired = settleStaminaItems(this.tables, state, now)
                    if (expired) context.push('CSProtoItemExpireChangeNtf', expired)
                    prepareStamina(this.tables, state, now)
                    preparePetHandbook(this.tables, state)
                }
                const automation = household && this.homeAutomationPolicy,
                    clientDriven = automation && homeClientDriven(this.tables, state, session),
                    workBoundary = automation && homeAutomationBoundary(e.name, state, now, clientDriven)
                let laborDisplayChanged = false
                // An unchanged household is settled again only when something is due.
                const homeBefore = household && this.store.layoutVersion === 5 ? householdInputs(state) : undefined,
                    calm =
                        homeBefore && !workBoundary && e.name !== 'CSProtoEnterHome'
                            ? householdCalm(this, session, homeBefore, now)
                            : undefined
                if (household) {
                    if (!calm || householdChecks.verify) {
                        const settleTogether =
                            workBoundary ||
                            homeAutomationDue(state, now, automation) ||
                            (automation &&
                                (e.name === 'CSProtoEnterHome' ||
                                    collectionDue(state, now) ||
                                    (!clientDriven && ranchDue(this.tables, state, now))))
                        const automated =
                            settleTogether &&
                            this.settleTimedHome(state, now, clientDriven, (meals ??= new Map()), session.homeMealStart)
                        if (automated?.plantedTrees) ndaySourceChanged = true
                        laborDisplayChanged = !!automated?.displayChanged
                        if (
                            !automated?.changed &&
                            !(automation && readDraftField(readDraftBranch(state, 'home'), 'automation')?.farm?.behind)
                        ) {
                            settleRanches(this.tables, state, now, this.rng)
                            settleCollections(this.tables, state, now, this.rng)
                        }
                        prepareHomeTrading(context, { historyNotice: e.name !== 'CSProtoCSHistoryReport' })
                    }
                    if (calm && !householdChecks.verify && productionIdle(state, now)) {
                        advanceQuietProduction(state, now)
                    } else if (this.productionWorkPolicy)
                        this.reviewProduction(
                            state,
                            now,
                            'settle',
                            { home: homeRevision, pet: petRevision },
                            (meals ??= new Map()),
                        )
                    else {
                        retimeProduction(this.tables, state, now)
                        refreshProduction(state, now)
                    }
                    if (calm && householdChecks.verify && productionIdle(state, now))
                        ensure(
                            sameHousehold(homeBefore, householdInputs(state)),
                            'Skipped home settlement had an effect',
                        )
                }
                if (e.name === 'CSProtoPlayableStart' && r.u32 === 60001) this.preparePetChoiceState(state)
                if (!battleReport) check('novice-progress', (c) => this.noviceTasks?.observe(c.state))
                if (!battleReport)
                    check('active-session', (c) => observeActiveSession(c.tables, c.state, c.now), activeTime)
                const activeCountersBefore = battleReport ? null : activeCounterSample(state)
                const repeatRosterBefore = battleReport ? null : repeatFormationBefore(this.tables, state)
                if (
                    e.name === 'CSProtoMultiCampaignPlayerLoaded' ||
                    e.name === 'CSProtoStartDungeonClientOk' ||
                    (e.name === 'CSProtoUseItem' && this.tables.find('common_item', r.itemid)?.useType === 17)
                )
                    validateMedicineLedger(state)
                if (!battleReport) settleHeroFood(context)
                if (!unchangedReadQueries.has(e.name)) settleFriendlyPetLife(context)
                reconcileMedicine(context)
                if (household) refreshPerennialWater(this.tables, state, now)
                if (household) refreshDnaTrees(this.tables, state, now)
                // Publish a calendar reset from a live context, including warm
                // reconnects; login preparation must not consume it silently.
                const calendar = !battleReport && refreshWorldDailyCollections(context)
                if (creating) prepareWorldAppearance(context)
                if (!battleReport) observeMountNoFood(context)
                if (!battleReport && homeEmptyWorkDue(state, now))
                    refreshHomeWorkState(this.tables, state, now, session.token)
                if (automation) requireFarmEditReady(e.name, r, state, automation)
                const handlerPetRevision = household && state.petRevision
                const response = invokeResourceHandler(handler, context, r)
                const handlerKeptRoster = household && handlerPetRevision === state.petRevision
                if (battleReport) flushEntrustCorpses(context)
                if (!unchangedReadQueries.has(e.name))
                    settleFriendlyPetLife(context, {
                        ready: [
                            'CSProtoMapLoadFinish',
                            'CSProtoMultiCampaignPlayerLoaded',
                            'CSProtoStartDungeonClientOk',
                        ].includes(e.name),
                    })
                publishWorldBossDaily(context)
                refreshWorldBossRespawns(context)
                if (e.name === 'CSProtoMultiCampaignPlayerLoaded') session.petHandbookReportReady = true
                if (household) refreshPerennialWater(this.tables, state, now)
                if (household) refreshDnaTrees(this.tables, state, now)
                if (!battleReport) check('cult-trial', reconcileCultTrialPreparation)
                if (battleReport || !this.teamV2.routeIndex.solo(session.id))
                    this.teamV2.observe(context, battleTeamRead)
                if (e.name === 'CSProtoHomeTechnologyLevelUp') reconcileRanchTechnology(this.tables, state)
                // 9596 is the current client readiness report; 9509 is only
                // reached after its existing dungeon-domain validation.
                // Server order is tested; Unity listener timing remains explicit.
                if (
                    (e.name === 'CSProtoMultiCampaignPlayerLoaded' && state.abyssRun?.map_id !== state.world.map_id) ||
                    (e.name === 'CSProtoStartDungeonClientOk' && state.abyssRun?.map_id === state.world.map_id)
                ) {
                    syncMedicineDelivery(context)
                    replayHeroFood(context)
                    syncClientMenuAvailability(context)
                }
                reconcileMedicine(context)
                syncMedicineExpiry(context)
                if (!battleReport) check('esc-background', notifyEscBackground)
                // Between Login and EnterGame the previous directory is still
                // authoritative. Rebuild dependent views at the entry snapshot.
                const pendingDirectory =
                    session.entered === false &&
                    state.systemUnlockProgress !== undefined &&
                    state.systemUnlockProgress?.sourceHash !== this.systemUnlocks.model.hash
                const notifySystems = !battleReport && !pendingDirectory
                if (notifySystems) check('social-wheel', notifySocialWheel)
                if (notifySystems) notifyPamiMail(context, e.name)
                if (!battleReport) notifyNovicePack(context, e.name)
                if (!battleReport) {
                    observeActiveCounters(context, activeCountersBefore)
                    observeRepeatStamina(context, activeCountersBefore)
                    check('active', notifyActive, activeTime)
                }
                if ((state.reputationRevision ?? 0) !== reputationRevision)
                    context.pushBefore('CSProtoReputationInfo', reputationSnapshot(this.tables, state))
                if (!battleReport) check('novice-tasks', (c) => this.noviceTasks?.notify(c))
                if ((state.playerCardRevision || 0) !== cardRevision)
                    context.pushBefore('CSProtoStandPlatesBagInfo', playerCardChanges(this.tables, state, cardBefore))
                if (household) {
                    const driven = homeClientDriven(this.tables, state, session),
                        homeAfter = homeBefore && householdInputs(state),
                        untouched = calm?.driven === driven && sameHousehold(homeBefore, homeAfter),
                        skip = untouched && productionIdle(state, now)
                    if (!skip || householdChecks.verify) {
                        reconcileHomeAutomation(this.tables, state, now, automation, {
                            clientDriven: driven,
                            meals: (meals ??= new Map()),
                            stationEdit: e.name === 'CSProtoPetStationed' && r.build_type === 1,
                        })
                        if (this.productionWorkPolicy) context.reconcileProductionWork()
                        else if (retimeProduction(this.tables, state, now)) refreshProduction(state, now)
                        const settled = homeBefore && householdInputs(state)
                        if (!untouched || householdChecks.verify || !sameHousehold(homeAfter, settled)) {
                            retimeRanches(this.tables, state, now)
                            retimeCollections(this.tables, state, now)
                        }
                        if (skip)
                            ensure(
                                sameHousehold(homeAfter, householdInputs(state)),
                                'Skipped home timing had an effect',
                            )
                        else if (
                            homeBefore &&
                            calm?.driven !== driven &&
                            sameHousehold(homeBefore, householdInputs(state))
                        )
                            rememberHousehold(
                                this,
                                session,
                                state,
                                homeBefore,
                                now,
                                driven,
                                exchangeClock(this.tables, now).settleAt,
                            )
                    }
                } else if (observation?.idleClock) {
                    state.home.productionWork.settledAt = observation.idleClock
                }
                if (
                    !battleReport &&
                    (laborDisplayChanged ||
                        (state.homeRevision ?? 0) !== homeRevision ||
                        (state.petRevision ?? 0) !== petRevision)
                )
                    refreshHomeWorkState(this.tables, state, now, session.token)
                if (e.name === 'CSProtoPlayerCustomData') this.finishPendingCharacterTask(context)
                if (!battleReport) check('campaign-tasks', (c) => this.recoverCompletedCampaignTasks(c))
                if ((state.taskItemRevision ?? 0) !== taskItemRevision)
                    context.pushBefore('CSProtoTaskSync', taskItemSnapshot(state))
                syncCurrencyMirrors(state.player)
                settleLinkPower()
                let updatedTasks = []
                if (watch)
                    updatedTasks = check('task-progress', (c) =>
                        refreshTaskProgress(c.tables, c.state, session.worldGridActive),
                    )
                else
                    observeSettled(resident, 'task-progress', state, (view) => {
                        const changed = refreshTaskProgress(this.tables, view, session.worldGridActive)
                        if (view === state) updatedTasks = changed
                        return changed.length > 0
                    })
                const visibleUpdates = (
                    (state.taskWorkFoodWitnessRevision ?? 0) !== workTaskRevision ? state.tasks : updatedTasks
                ).filter(
                    (task) =>
                        taskVisibleAtLevel(this.tables, state, task) &&
                        task.task_id !== state.pendingTaskStorySync?.task_id,
                )
                if (visibleUpdates.length) context.push('CSProtoTaskSync', { tasks: visibleUpdates })
                const levelChanged = readDraftField(state.player, 'basic_info').lv !== playerLevelBefore
                const activityGuides = notifySystems
                    ? check('guide-tasks', (c) => this.activities.ensureGuideTasks(c.state, now), guideTime)
                    : []
                const newTasks =
                    battleReport && !levelChanged
                        ? []
                        : [
                              ...activityGuides,
                              ...check('unlock-tasks', (c) => unlockAutomaticTasks(c.tables, c.state, now)),
                          ]
                if (newTasks.length)
                    context.push('CSProtoTaskSync', { ...taskSnapshot(this.tables, state), new_task_ids: newTasks })
                else if (levelChanged)
                    context.push(
                        'CSProtoTaskSync',
                        taskSnapshot(this.tables, state, { previousLevel: playerLevelBefore }),
                    )
                // Task triggers can satisfy GetTask (2008) on this very request.
                // Observe once, after the automatic accept list is final.
                if (notifySystems) {
                    const favorChanged = takeHeroFavorLevelChange(state, context)
                    if (favorChanged || journeyNamed(e.name)) notifyJourney(context, e.name, favorChanged)
                    else {
                        const seen = {}
                        check('journey', (c) => notifyJourney(c, e.name, false, seen), journeyTime)
                    }
                }
                if (readDraftField(state.player, 'basic_info').lv !== playerLevelBefore && state.home?.technology) {
                    technologyPoints(this.tables, state)
                    state.homeRevision = (state.homeRevision || 0) + 1
                }
                const taskMove = !battleReport && check('task-scenes', prepareTaskTransition)
                if (taskMove) {
                    markAchievementSource(state, 'pet-roster')
                    markAchievementSource(state, 'hero-roster')
                    syncTransferredParty({ ...context, push: context.pushBefore }, {}, taskMove.party)
                }
                if (!battleReport && check('trial-group', (c) => expireTaskTrialGroup(c.tables, c.state))) {
                    context.pushBefore('CSProtoTrialDatas', trialPayload(state))
                    context.pushBefore('CSProtoSyncPlayerData', {
                        heros_info: state.player.heros_info,
                        group_mgrs: state.player.group_mgrs,
                    })
                    syncBattle({ ...context, push: context.pushBefore })
                }
                if (!battleReport) {
                    if (taskVisibilityChanged && source)
                        refreshRandomHabitats(context, { previousTasks: source, before: true })
                    else check('habitats', refreshRandomHabitats)
                }
                refreshWorldEnemyRespawns(context, { checkBlocked: !battleReport })
                prepareWeeklyRareKibo(context)
                const saddlesChanged =
                    !battleReport && ledgerChanged(saddlesBefore, readDraftField(state, 'mountSaddles'))
                const gainedPets =
                    !battleReport && (state.petRevision ?? 0) !== petRevision
                        ? addedRows(petIdsBefore(), petView(state))
                        : null
                if (context.evolvedMount) gainedPets.push(context.evolvedMount)
                const mountAcquisition = saddlesChanged || !!gainedPets?.length
                const mountNotices = mountAcquisition
                    ? applyMountUnlocks(
                          this.tables,
                          state,
                          gainedPets ?? [],
                          saddlesChanged ? ownedSaddlesBefore : undefined,
                      )
                    : undefined
                // Only a pure battle progress change can skip acquisition, box
                // and deletion projections. Keep the normal path for mixed grants.
                const battlePets = context.battlePetSync
                const progressOnly =
                    battleReport && battlePets?.beforeRevision === petRevision && state.petRevision === petRevision + 1
                const petExploration =
                    !progressOnly && (state.petRevision ?? 0) !== petRevision
                        ? observePetExploration(this.tables, state, now)
                        : null
                const reportRewardsChanged = !battleReport && settlePetHandbookReports(this.tables, state)
                if (!battleReport) preparePetHandbook(this.tables, state)
                if (notifySystems) check('battle-pass', notifyBattlePassTasks, battlePassTime)
                else if (battleReport && !pendingDirectory) notifyCombatBattlePass(context, combatPassBefore)
                // Survey reads the same settled acquisition fact as11020.
                // Publish after settlement, including hatch/evolution/reward
                // producers that are not named CatchPet or GMCommand.
                // 11223 reserves/refunds a card, 11224 ends presentation, and
                // even 10714 can replay a prior success. Only a fresh acquisition
                // or another changed source needs a new activity directory.
                const catchAction =
                    e.name === 'CSProtoCatchPet' ||
                    e.name === 'CSProtoCatchPetCard' ||
                    e.name === 'CSProtoCatchPetPlayOver'
                const grantActivity =
                    context.productionCollected || catchAction
                        ? (context.productionCollected && this.activities.productionRewards) ||
                          levelChanged ||
                          updatedTasks.length ||
                          newTasks.length ||
                          gainedPets?.length ||
                          this.activities.due(state, now)
                        : e.name === 'CSProtoProductFinish'
                // Map-gated activities query the client's 9123 cache on receipt.
                if (
                    (taskVisibilityChanged || levelChanged) &&
                    (session.worldGridActive || e.name === 'CSProtoClientQueryGridObjs')
                )
                    syncWorldMapUnlocks(
                        this.tables,
                        state,
                        context.readProjection(worldMapProjection),
                        stageProjection,
                        context.pushBefore,
                    )
                const stepUnlock =
                    notifySystems &&
                    ((e.name === 'CSProtoTaskClientAfter' &&
                        this.activities.activitySteps.get(r.task_id)?.has(r.node_id)) ||
                        (e.name === 'CSProtoMultiTaskClientAfter' &&
                            r.task_params.some(({ task_id, node_id }) =>
                                this.activities.activitySteps.get(task_id)?.has(node_id),
                            )))
                if (stepUnlock) {
                    // Let TaskStore apply the whole 9853 update before checking
                    // the activity's new step condition on the client.
                    this.activities.notify({ ...context, pushBefore: context.push })
                } else if (
                    notifySystems &&
                    (reportRewardsChanged ||
                        grantActivity ||
                        // A trace or node acknowledgement changes TaskStore. Only
                        // 12045 steps (above), real rewards and other activity
                        // inputs need a directory rebuild. TaskFinish still
                        // publishes the 2007 completion and seven-day counters.
                        (deferredTaskProgress.has(e.name)
                            ? levelChanged ||
                              gainedPets?.length ||
                              activityGuides.length ||
                              response?.rewards?.length ||
                              this.activities.due(state, now)
                            : e.name.startsWith('CSProtoTask')) ||
                        /^(CSProtoGMCommand|CSProtoAddChat|CSProtoLvUp|CSProtoEnterEntrust|CSProtoQuitEntrust)/.test(
                            e.name,
                        ))
                )
                    this.activities.notify(context)
                // Player XP can cross a level on any reward request, even
                // when that protocol normally has no activity side effects.
                else if (levelChanged && !pendingDirectory)
                    this.activities.notifyLevelChange(context, playerLevelBefore)
                else if (
                    !pendingDirectory &&
                    (ndaySourceChanged ||
                        context.productionCollected ||
                        e.name === 'CSProtoJourneyTaskFinish' ||
                        e.name === 'CSProtoFieldPlant' ||
                        e.name === 'CSProtoCollectBuildCreate' ||
                        readDraftField(state, 'dailyActive')?.eliteDefeatsOrCaptures !== eliteBefore ||
                        (battleReport &&
                            (readDraftField(state, 'crisisDungeons')?.revision ?? 0) !== progressBefore.crisis))
                )
                    this.activities.nday(state, now, (snapshot) => context.pushBefore('SCProtoNDayInfoSync', snapshot))
                const reports = battleReport
                    ? []
                    : takePetHandbookReports(this.tables, state, session.petHandbookReportReady)
                const handbookPayload = battleReport ? null : takePetHandbookSync(state, this.tables)
                const split = context.newCatch && captureHandbookUpdates(context.newCatch, handbookPayload, reports)
                const handbookSync = handbookPayload
                    ? [this.packet('CSProtoPetHandbookInfoSync', split?.acquired ?? handbookPayload)]
                    : []
                for (const report of reports) handbookSync.push(this.packet('SCProtoPetHandbookReportReward', report))
                if (split) handbookSync.push(this.packet('CSProtoPetHandbookInfoSync', split.paid))
                // Mutation earning changes only the credited permanent records. Select
                // this delta here, after all ordinary task/derived processing; any
                // other pet revision, insertion, deletion or presentation change
                // retains the original complete-bag and deletion contract.
                const sourcePetSync = context.mutationSourcePetSync
                const roster = petView(state)
                const sourceOnlyPets =
                    sourcePetSync?.version === 1 &&
                    !sourcePetSync.disabled &&
                    sourcePetSync.beforeRevision === petRevision &&
                    sourcePetSync.expectedRevision === (state.petRevision || 0) &&
                    petIdsBefore().length === roster.length &&
                    petIdsBefore().every((id, index) => id === roster[index].guid) &&
                    petViewBefore === hiddenTaskPetGuids(this.tables, state).join(',')
                const acquisition =
                    acquisitionBefore &&
                    gainedPets?.length &&
                    !context.evolvedMount &&
                    !hiddenTaskPetGuids(this.tables, state).length
                        ? acquisitionDelta(
                              this.tables,
                              state,
                              acquisitionBefore,
                              roster,
                              previousMount,
                              handbookBonusesBefore,
                          )
                        : undefined
                const notifiedPets = sourceOnlyPets
                    ? roster.filter((pet) => sourcePetSync.guids.includes(pet.guid))
                    : (acquisition?.profiles ?? roster)
                const growth = context.petGrowth
                const updatedPet = growth && findActor(roster, growth.guid)
                const boxMove = context.petBoxMove
                const fed = context.fedMount && petByGuid(state, context.fedMount.guid)
                const attributesFirst = updatedPet && (growth.replaceGene || e.name === 'CSProtoLvUpPet')
                // Entry migrates the saved unlocks first and grants by itself.
                if (!battleReport && session.entered) {
                    const missing = missingMainHeroForms(this.tables, state)
                    if (missing.length) grantRewards(this.tables, state, missing, 0, { now })
                }
                // A handbook level may affect multiple actors, but only the
                // trained pet's 6517 profile changes. Scope 10006 separately.
                const isolated =
                    !!(updatedPet || boxMove) &&
                    state.petRevision === petRevision + 1 &&
                    (state.homeRevision || 0) === homeRevision &&
                    !context.battleLevelActors &&
                    !mountAcquisition &&
                    (updatedPet ||
                        !ledgerChanged(handbookBonusesBefore, readDraftField(state, 'petHandbookBonuses'))) &&
                    !petViewBefore &&
                    !hiddenTaskPetGuids(this.tables, state).length &&
                    petIdsBefore().length === roster.length &&
                    petIdsBefore().every((id, i) => roster[i].guid === id)
                // Ordinary requests can settle work around an unrelated handler.
                // Only use the final sparse edits if the handler left the roster
                // alone and no other battle source requires a full refresh.
                const explicitWork = context.fedMount || stationRequests.has(e.name)
                const timedWork =
                    handlerKeptRoster &&
                    (state.petRevision ?? 0) !== petRevision &&
                    this.syncOptimization &&
                    session.entered &&
                    !growth &&
                    !boxMove &&
                    !context.equipmentAttributeSources &&
                    (state.vehicleRevision ?? 0) === vehicleRevision &&
                    (state.ornamentRevision ?? 0) === ornamentRevision &&
                    (state.petSkinRevision ?? 0) === petSkinRevision
                const workProfiles =
                    (explicitWork || timedWork) &&
                    (state.petRevision ?? 0) !== petRevision &&
                    !petViewBefore &&
                    !hiddenTaskPetGuids(this.tables, state).length &&
                    !mountAcquisition &&
                    !context.battleLevelActors &&
                    !context.heroGrowth &&
                    state.world.map_id === context.previousMapId &&
                    state.world.mount === previousMount &&
                    heroView(state).length === heroCountBefore &&
                    !ledgerChanged(handbookBonusesBefore, readDraftField(state, 'petHandbookBonuses')) &&
                    (hasPetDraft(state)
                        ? explicitWork
                            ? editedPetProfiles(state, onlyWorkChanged)
                            : timedWorkerProfiles(state, previousMount)
                        : fed &&
                            state.petRevision === petRevision + 1 &&
                            (state.homeRevision || 0) === homeRevision &&
                            petIdsBefore().length === roster.length &&
                            petIdsBefore().every((id, i) => roster[i].guid === id)
                          ? [fed]
                          : undefined)
                // Moving, swapping or sorting does not change combat stats or create pets.
                // Use the final roster after observers, preserving its order.
                const profileDelta = isolated
                    ? boxMove
                        ? roster.filter((pet) => boxMove.guids.has(pet.guid))
                        : [updatedPet]
                    : progressOnly
                      ? battlePets.pets
                      : workProfiles
                const petVisibilityChanged =
                    !battleReport && petViewBefore !== hiddenTaskPetGuids(this.tables, state).join(',')
                const petSync = profileDelta
                    ? [
                          this.packet(
                              'CSProtoPetInfoSync',
                              petSyncPresentation(
                                  this.tables,
                                  state,
                                  {
                                      pet_infos: { pets: profileDelta },
                                      ...(growth?.evolved ? { record_pets: state.recordPets ?? [] } : {}),
                                  },
                                  this.protocol,
                                  { profilesOnly: true },
                              ),
                          ),
                      ]
                    : (state.petRevision || 0) !== petRevision || petVisibilityChanged
                      ? [
                            this.packet(
                                'CSProtoPetInfoSync',
                                petSyncPresentation(this.tables, state, {
                                    ...releaseFields(state, 'pet', now, this.releaseResetHour),
                                    record_pets: state.recordPets ?? [],
                                    pet_infos: bagDelta(
                                        'pets',
                                        petIdsBefore(),
                                        roster,
                                        e.name === 'CSProtoDelPet' &&
                                            state.petRevision === petRevision + 1 &&
                                            petViewBefore === hiddenTaskPetGuids(this.tables, state).join(',')
                                            ? r.pet_list
                                            : undefined,
                                        notifiedPets,
                                    ),
                                }),
                            ),
                        ]
                      : []
                // Lua initializes the default box list. A roster change does not
                // rename every box. Only introduce the new destination on a move.
                if (boxMove?.addedBox)
                    petSync.push(this.packet('CSProtoPetBoxInfoSync', { box_infos: [boxMove.addedBox] }))
                includeNewHeroActors(context, heroCountBefore)
                if (updatedPet && petSync.length) {
                    const scope = isolated ? petGrowthBattleScope(context, updatedPet, handbookBonusesBefore) : null
                    if (!isolated || scope)
                        syncBattle(
                            { ...context, push: context.pushBefore },
                            {
                                ...scope,
                                geneReplacement: growth.replaceGene && {
                                    guid: updatedPet.guid,
                                    isolated,
                                    prime: (value) => before.unshift(statePacket('CSProtoHeroAttrInfoSync', value)),
                                },
                            },
                        )
                } else if (progressOnly || (!petSync.length && context.battleLevelActors)) {
                    const actorIds = progressOnly ? battlePets.actorIds : context.battleLevelActors
                    if (actorIds.size)
                        syncBattle({ ...context, push: context.pushBefore }, { actorIds, refreshActorIds: actorIds })
                } else if (petSync.length && !isolated && !workProfiles)
                    syncBattle({ ...context, push: context.pushBefore }, { unchangedBoxedPets: acquisition?.unchanged })
                else if (context.heroGrowth) {
                    const update = { ...context, push: context.pushBefore }
                    const changed = context.heroGrowth.reassignedPets
                    if (changed?.size)
                        context.pushBefore('CSProtoPetInfoSync', {
                            pet_infos: { pets: roster.filter((p) => changed.has(p.guid)) },
                        })
                    if (
                        (state.homeRevision || 0) !== homeRevision ||
                        state.world.map_id !== context.previousMapId ||
                        ledgerChanged(handbookBonusesBefore, readDraftField(state, 'petHandbookBonuses'))
                    )
                        syncBattle(update)
                    else syncHeroGrowthBattle(update)
                } else if (!battleReport) syncHandbookAttributes(context, handbookBonusesBefore)
                if (context.heroGrowth?.reassignedPets) {
                    // A simultaneous home withdrawal already sent the complete
                    // pet and attribute updates. Activate groups after either path.
                    // FormationGroup.Populate replaces only the named team's slots.
                    // General wear and trial changes can still affect multiple teams.
                    const selected = context.heroGrowth.formation
                    const groups = selected ? [selected] : state.player.group_mgrs
                    context.pushBefore('CSProtoSyncPlayerData', {
                        group_mgrs: isHomeMap(this.tables, state) ? groups.map((m) => ({ ...m, src: 1 })) : groups,
                    })
                }
                // A meal can change the active mount's speed without any other
                // combat attributes changing. A full refresh already includes it.
                if (
                    fed &&
                    profileDelta &&
                    state.world.status === 1 &&
                    state.world.mount === fed.guid &&
                    mountSpeedBand(this.tables, fed.config_id, context.fedMount.before) !==
                        mountSpeedBand(this.tables, fed.config_id, fed.satiety_val)
                )
                    publishMountSpeed(context, fed)
                // Full pet refreshes already include unmodified speeds. A
                // plain leave, direct swap or scene cleanup may have no such refresh.
                if (previousMount && previousMount !== '0' && previousMount !== state.world.mount && !petSync.length) {
                    publishMountSpeed(
                        {
                            ...context,
                            pushBefore: (name, value) => before.unshift(statePacket(name, value)),
                        },
                        petByGuid(state, previousMount),
                        true,
                    )
                }
                const packets = e.rsp && !e.pushOnly ? [reply(response || {})] : []
                if (context.simpleProductUpdate)
                    packets.unshift(
                        this.packet(
                            'CSProtoSimpleProductFinish',
                            simpleProductSnapshot(state, this.tables, context.simpleProductUpdate),
                        ),
                    )
                const eggSync =
                    (state.eggRevision || 0) !== eggRevision
                        ? [
                              this.packet('CSProtoPetEggInfoSync', {
                                  ...releaseFields(state, 'egg', now, this.releaseResetHour),
                                  ...hatchCardSyncFields(this.tables, state),
                                  egg_infos: bagDelta(
                                      'eggs',
                                      eggIdsBefore(),
                                      state.petEggs || [],
                                      e.name === 'CSProtoDelEgg' && state.eggRevision === eggRevision + 1
                                          ? r.egg_list
                                          : undefined,
                                  ),
                              }),
                          ]
                        : []
                // A later award/revision must still use the normal additional sync.
                const ornamentSync =
                    (state.ornamentRevision || 0) !== ornamentRevision &&
                    (context.ornamentSync?.revision !== state.ornamentRevision ||
                        context.ornamentSync?.smeltNum !== (state.ornamentSmeltNum || 0))
                        ? [
                              this.packet('CSProtoUpdateOrnament', {
                                  ornaments: addedRows(ornamentIdsBefore(), state.ornaments || []),
                                  guid: removedIds(ornamentIdsBefore(), state.ornaments || []),
                                  smelt_num: state.ornamentSmeltNum || 0,
                              }),
                          ]
                        : []
                if (watch) check('home-stage', (c) => reconcileHomeStage(c.tables, c.state))
                else observeSettled(resident, 'home-stage', state, (view) => reconcileHomeStage(this.tables, view))
                if (!battleReport) finishStamina(this.tables, state, now)
                if (!battleReport) observeMountNoFood(context)
                if (battleReport || combatNotice) {
                    if (petSync.length) markAchievementSource(state, 'pet-roster')
                    if ((state.homeRevision ?? 0) !== homeRevision) markAchievementSource(state, 'home-state')
                    if ((state.ornamentRevision ?? 0) !== ornamentRevision) markAchievementSource(state, 'ornaments')
                    if (updatedTasks.length || newTasks.length) markAchievementSource(state, 'completed-task-node')
                }
                if (!battleReport) notifyAchievements(context)
                const collectionExploration =
                    (state.homeRevision || 0) !== homeRevision
                        ? observeCollectionExploration(this.tables, state, now)
                        : null
                if (!battleReport) check('fruit-stars', (c) => refreshPendingFruitTreeStars(c.tables, c.state))
                // Building this message settles technology and fills defaults in
                // place. A battle report still shares its home with saved data.
                if (battleReport && (state.homeRevision || 0) !== homeRevision) state.home = copyData(state.home)
                const homeSync = []
                // Any other home change (including newly learned automatic
                // nodes) still needs the complete 6102 before the reply.
                if (context.openedTechnologyId && state.homeRevision === homeRevision + 1)
                    homeSync.push(
                        this.packet(
                            'CSProtoHomeTechnologyTypeSync',
                            technologyFirstOpenSync(this.tables, state, context.openedTechnologyId),
                        ),
                    )
                else if (context.dormEntry || (state.homeRevision || 0) !== homeRevision) {
                    // Both a visit and a live style change need the final home
                    // snapshot before 6215/6217. Build it once, including deletions.
                    const packet = this.packet('CSProtoHomeSync', {
                        ...homePayload(this.tables, state),
                        del_builds: removedIds(homeBuildIdsBefore(), state.home.builds),
                        del_wishlist: removedIds(homeWishIdsBefore(), state.home.wishlist, 'uid'),
                    })
                    if (context.dormEntry) before.unshift(packet)
                    else homeSync.push(packet)
                }
                if (!battleReport && pruneItemShortcuts(state, now))
                    context.pushBefore('CSProtoShortcutDataSync', shortcutSnapshot(state, now))
                const playerDelta = {}
                if (context.battleHeroUpdates) playerDelta.heros_info = { heros: context.battleHeroUpdates }
                const growthOwners = context.heroGrowth?.skipHeroProfile ? undefined : context.heroGrowth?.owners
                if (growthOwners || context.chestHeroIds?.size) {
                    const owners =
                        growthOwners && context.chestHeroIds
                            ? new Set([...growthOwners, ...context.chestHeroIds])
                            : (growthOwners ?? context.chestHeroIds)
                    const heros = heroView(state).filter((hero) => owners.has(hero.guid))
                    ensure(heros.length === owners.size, 'Missing upgraded hero', ErrorCode.HeroNotExist)
                    const battle_infos = readDraftField(
                        readDraftBranch(state.player, 'heros_info'),
                        'battle_infos',
                    ).filter((row) => owners.has(row.hero_id))
                    const other = context.battleHeroUpdates?.filter((row) => !owners.has(row.guid))
                    playerDelta.heros_info = { heros: other?.length ? [...other, ...heros] : heros, battle_infos }
                }
                const refreshHeroes = !!playerDelta.heros_info || e.name === 'CSProtoHeroUpdateSkin'
                const refreshPets = (state.petRevision ?? 0) !== petRevision
                if (refreshHeroes || refreshPets) refreshPlayerShowcase(this.tables, state, refreshHeroes, refreshPets)
                const cardHeroesChanged = heroView(state).length !== heroCountBefore
                const cardAppearanceChanged =
                    petVisibilityChanged ||
                    (refreshPets &&
                        !battleReport &&
                        (!!gainedPets?.length ||
                            roster.length !== petIdsBefore().length ||
                            e.name === 'CSProtoGMCommand'))
                if (cardPointsChanged || cardHeroesChanged || handbookPayload || cardAppearanceChanged)
                    refreshCardStats(this.tables, state, {
                        appearances: cardAppearanceChanged,
                        points: cardPointsChanged,
                        heroes: cardHeroesChanged,
                        pets: !!handbookPayload,
                    })
                // HeroManager 06033c3e looks up each new form, so its roster row goes first.
                if (cardHeroesChanged || context.mainHeroFormChanged) {
                    const heroForms = mainHeroFormSnapshot(this.tables, state)
                    if (heroForms) context.pushBefore('SCProtoMainHeroFormSync', heroForms)
                }
                // Keep map-change refunds in the same transaction and inventory delta.
                if (state.world.map_id !== context.previousMapId) refundTransferredThrows(context)
                if (snapshot) assetsBefore.delete(state)
                if (original) {
                    if (Object.getOwnPropertyDescriptor(state, 'taskEvents')?.get) state.taskEvents = snapshot.events
                }
                if (
                    original
                        ? assetChanged(state.player, 'sbag_infos', original)
                        : inventoryChanged(bagBefore, readBag(state.player))
                )
                    playerDelta.sbag_infos = inventorySync(bagBefore, state.player.sbag_infos)
                if (
                    original
                        ? assetChanged(state.player, 'soulessence_infos', original)
                        : borrowedSouls
                          ? borrowedSouls !== readDraftField(state.player, 'soulessence_infos')
                          : essenceBefore !== JSON.stringify(state.player.soulessence_infos)
                ) {
                    const previous = original?.soulessence_infos ?? borrowedSouls ?? JSON.parse(essenceBefore)
                    const delta = soulBagDelta(previous, state.player.soulessence_infos)
                    if (delta) playerDelta.soulessence_infos = delta
                }
                if (
                    resident
                        ? !sameData(state.player.basic_info, original.basic_info)
                        : JSON.stringify(readDraftField(state.player, 'basic_info')) !== basicBefore
                )
                    playerDelta.basic_info = state.player.basic_info
                if (
                    resident
                        ? assetChanged(state.player, 'attr_infos', original)
                        : JSON.stringify(readDraftField(state.player, 'attr_infos')) !== attrsBefore
                )
                    playerDelta.attr_infos = state.player.attr_infos
                const playerSync = Object.keys(playerDelta).length
                    ? [this.packet('CSProtoSyncPlayerData', playerDelta)]
                    : []
                const saddleSync = mountAcquisition
                    ? [
                          this.packet('CSProtoRideMountInfo', {
                              ...mountPayload(this.tables, state),
                              pet_2_ids: mountNotices,
                          }),
                      ]
                    : e.name === 'CSProtoRankUpPet'
                      ? [this.packet('CSProtoRideMountInfo', mountPayload(this.tables, state))]
                      : []
                const bookSync = ledgerChanged(booksBefore, readDraftField(state, 'readingBooks'))
                    ? [
                          this.packet('CSProtoReadHandbookInfoSync', {
                              infos: Object.values(state.readingBooks ?? {}),
                              send_type: 1,
                          }),
                      ]
                    : []
                if (taskVisibilityChanged || levelChanged) {
                    const exploration = observeMapUnlockExploration(this.tables, state, now)
                    if (exploration) context.push('CSProtoWorldExplorationSync', exploration)
                }
                if (!battleReport) validateRepeatFormation(this.tables, state, repeatRosterBefore)
                if (['CSProtoWorldCheckpointOpen', 'CSProtoWorldCheckpointClose'].includes(e.name))
                    context.push('CSProtoWorldCheckpointSync', checkpointSnapshot(state))
                if (
                    !battleReport &&
                    (newTasks.length || levelChanged || !readDraftField(state, 'homeExchange')) &&
                    homeExchangeDue(this.tables, state, now)
                )
                    prepareHomeTrading(context)
                const medicineCleanup = personalBuffFrames(takeMedicineCleanupPayload(state)).map((value) =>
                    this.packet('CSProtoWorldBuffSync', value),
                )
                publishSoloMemberChange(context, memberBefore)
                const battleNotices = progressBefore && publishBattleProgress(this, context, progressBefore)
                // MountStore merges 6592 by GUID. Wheel edits only change
                // positions. Acquisitions still need the new actors' attributes.
                const vehicleSync = []
                if ((state.vehicleRevision ?? 0) !== vehicleRevision) {
                    if (context.vehicleWheelEdit && state.vehicleRevision === vehicleRevision + 1)
                        vehicleSync.push(
                            this.packet('SCProtoVehicleDataSync', { owned_vehicles: context.vehicleWheelEdit }),
                        )
                    else
                        vehicleSync.push(
                            this.packet('SCProtoVehicleDataSync', vehicleSnapshot(this.tables, state)),
                            this.packet('CSProtoHeroAttrInfoSync', {
                                heros: vehicleBattleAttributes(this.tables, state),
                            }),
                        )
                }
                // Level gains and full-slot replacements prime attributes
                // first. Fruit appends and aptitude changes keep profile-first.
                // The 6118 success callback reads the old field's follower
                // list to mark the whole footprint before 6102 empties it.
                const unplantReplyFirst = e.name === 'CSProtoFieldUnplant' && homeSync.length > 0
                // A fresh 10714 publishes the instance, handbook, report
                // and updated XP before the client starts its animation.
                const catchFirst = !!context.newCatch && !attributesFirst
                const systemPackets = [
                    ...medicineCleanup,
                    ...((state.appearanceRevision ?? 0) !== appearanceRevision
                        ? appearanceRewardPackets(this, state, previousClothes, previousSkins)
                        : []),
                    ...((state.petSkinRevision ?? 0) !== petSkinRevision
                        ? [this.packet('CSProtoPetSkinInfoSync', petSkinsSnapshot(this.tables, state))]
                        : []),
                    ...vehicleSync,
                    ...((state.worldPointRewardRevision ?? 0) !== worldPointRewardRevision
                        ? [this.packet('CSProtoWorldMapPointSync', { u32s: state.world.points })]
                        : []),
                    ...(catchFirst ? petSync : attributesFirst ? before : playerSync),
                    ...bookSync,
                    ...handbookSync,
                    ...(catchFirst ? playerSync : petSync),
                    ...(petExploration ? [this.packet('CSProtoWorldExplorationSync', petExploration)] : []),
                    ...saddleSync,
                    ...(attributesFirst ? playerSync : before),
                    ...eggSync,
                    ...ornamentSync,
                    ...(unplantReplyFirst ? packets : []),
                    ...homeSync,
                    ...(meals?.size ? mealPackets(this, state, session, now, meals, { pushSeq: frame.pushSeq }) : []),
                    ...(collectionExploration
                        ? [this.packet('CSProtoWorldExplorationSync', collectionExploration)]
                        : []),
                    ...(unplantReplyFirst ? [] : packets),
                    ...pushes,
                    ...(battleNotices ?? []),
                    ...((state.explorationKillRevision ?? 0) !== explorationKillRevision
                        ? [this.packet('CSProtoWorldExplorationSync', killExplorationSnapshot(this.tables, state))]
                        : []),
                ]
                // observe() advances permanent grants but defers the public locks
                // to deliver(). Keep these adjacent so battle/Journey readers see
                // a consistent pair and the original 5008 still precedes 10600.
                const systemPlan =
                    readDraftField(state, 'systemUnlockProgress') === undefined
                        ? null
                        : this.systemUnlocks.observe(state)
                const delivered = this.systemUnlocks.deliver(state, systemPackets, systemPlan, (name, value) =>
                    this.packet(name, value),
                )
                this.appendActivitySystemUnlock(delivered, state, session.id, now, systemPlan)
                this.appendJourneySystemUnlock(delivered, context, systemPlan?.ids ?? [])
                insertJourneyUnlock(this, delivered, priorJourney, state)
                notifyPamiSystemUnlock(
                    { ...context, push: (name, value) => delivered.push(this.packet(name, value)) },
                    systemPlan?.ids ?? [],
                )
                observation?.finish(state, delivered.length - packets.length - pushes.length, before, calendar)
                const output = syncPlan
                    ? syncPlan.finish(
                          delivered,
                          e.name,
                          ['CSProtoTaskClientCondAfter', 'CSProtoTaskClientAfter', 'CSProtoTaskAccept'].includes(e.name)
                              ? r.task_id
                              : undefined,
                      )
                    : delivered
                if (battleReport || combatNotice) return projections ? projections.finish(output) : output
                return (projections ??= new RequestProjections(this, session, now)).finish(output, true)
            },
            mountActionPersistence(
                systemUnlockPersistence(
                    dnaTreePersistence({
                        commitOwner,
                        managedRows: true,
                        // Every observer still runs and the reply waits for the commit.
                        local:
                            this.store.layoutVersion === 5 &&
                            e.name !== 'CSProtoBattleInfoReduce' &&
                            !wholeRequests.has(e.name),
                        // These belong to the running scene, which is saved on a
                        // timer. Shared runs and duels are not.
                        timedSave: timedFields.has(e.name)
                            ? (state) =>
                                  !state.sharedTeamRun &&
                                  !state.combat?.npcDuel &&
                                  !this.teamV2.runs.routingVersion.get(session.id)?.run_id &&
                                  timedFields.get(e.name)
                            : undefined,
                        observation,
                        achievementSources:
                            this.store.layoutVersion === 5 && e.name !== 'CSProtoBattleInfoReduce' && this.tables,
                        observersComplete:
                            e.name === 'CSProtoBattleInfoReduce' || combatNotice
                                ? undefined
                                : () => projections?.ready === true,
                        defer:
                            deferredMessages.has(e.name) &&
                            !(this.store.layoutVersion === 5 && durableProgress.has(e.name)) &&
                            !(e.name === 'CSProtoBattleInfoReduce' && battleTeamRead?.route?.run_id),
                        // Scoped task retries still run observers and encoding.
                        // Persist real changes; a pure terminal ACK needs no write.
                        skipUnchanged:
                            unchangedReadQueries.has(e.name) ||
                            (e.name === 'CSProtoClientBehaviourRecord' && [2508, 2526, 12217].includes(r.key)),
                        // Pure phase/trace acknowledgments do not require a disk commit.
                        // Item actions and newly granted After rewards remain durable.
                        logDeferred: deferredTaskProgress.has(e.name),
                        // Initialize requests also pass through common task recovery.
                        // Newly granted After items must not wait for the metadata flush.
                        persistWhen:
                            e.name === 'CSProtoBattleInfoReduce'
                                ? (draft, base) =>
                                      (this.store.layoutVersion === 5 &&
                                          (draft.combat?.enemyTerminals !== base.combat?.enemyTerminals ||
                                              taskProgressChanged(draft, base))) ||
                                      draft.abyss !== base.abyss ||
                                      draft.cultTrial?.timeout_at_ms !== base.cultTrial?.timeout_at_ms ||
                                      (draft.npcFastKillProgress?.revision ?? 0) !==
                                          (base.npcFastKillProgress?.revision ?? 0) ||
                                      (draft.rubyConsumeProgress?.noticeRevision ?? 0) !==
                                          (base.rubyConsumeProgress?.noticeRevision ?? 0) ||
                                      (draft.morwynConsumeProgress?.noticeRevision ?? 0) !==
                                          (base.morwynConsumeProgress?.noticeRevision ?? 0) ||
                                      (draft.rebornDoors?.settlementRevision ?? 0) !==
                                          (base.rebornDoors?.settlementRevision ?? 0) ||
                                      (draft.rebornDoors?.lootRevision ?? 0) !==
                                          (base.rebornDoors?.lootRevision ?? 0) ||
                                      (draft.combat?.worldRewardRevision ?? 0) !==
                                          (base.combat?.worldRewardRevision ?? 0) ||
                                      (draft.petRevision ?? 0) !== (base.petRevision ?? 0) ||
                                      draft.weeklyDungeonRecords !== base.weeklyDungeonRecords ||
                                      (draft.materialClearRevision ?? 0) !== (base.materialClearRevision ?? 0) ||
                                      (draft.mainEntrustClearRevision ?? 0) !== (base.mainEntrustClearRevision ?? 0) ||
                                      (draft.repeatClearRevision ?? 0) !== (base.repeatClearRevision ?? 0) ||
                                      crisisRevision(draft) !== crisisRevision(base) ||
                                      (draft.npcDuelWeatherProgress?.revision ?? 0) !==
                                          (base.npcDuelWeatherProgress?.revision ?? 0) ||
                                      (draft.explorationKillRevision ?? 0) !== (base.explorationKillRevision ?? 0) ||
                                      (draft.enemyBreakProgress?.revision ?? 0) !==
                                          (base.enemyBreakProgress?.revision ?? 0) ||
                                      (draft.worldBossKillProgress?.revision ?? 0) !==
                                          (base.worldBossKillProgress?.revision ?? 0) ||
                                      (draft.worldBossNoDamageProgress?.revision ?? 0) !==
                                          (base.worldBossNoDamageProgress?.revision ?? 0) ||
                                      (draft.worldBossDaily?.revision ?? 0) !== (base.worldBossDaily?.revision ?? 0) ||
                                      (draft.worldBossRespawns?.revision ?? 0) !==
                                          (base.worldBossRespawns?.revision ?? 0) ||
                                      (draft.worldEnemyRespawns?.revision ?? 0) !==
                                          (base.worldEnemyRespawns?.revision ?? 0) ||
                                      (draft.cultRankRevision ?? 0) !== (base.cultRankRevision ?? 0) ||
                                      battleNoticeChanged(draft, base)
                                : deferredTaskProgress.has(e.name) || e.name === 'CSProtoRequestHeroElement'
                                  ? (draft, base) => {
                                        if ((draft.taskItemRevision ?? 0) !== (base.taskItemRevision ?? 0)) return true
                                        // Also cover another task completed by the normal recovery pass.
                                        const before = readDraftField(base, 'taskAfterReceipts'),
                                            after = readDraftField(draft, 'taskAfterReceipts')
                                        // Merely classifying durability must not detach the historical ledger.
                                        return (
                                            after !== before &&
                                            Object.entries(after ?? {}).some(
                                                ([key, rewards]) => !before?.[key] && rewards.length > 0,
                                            )
                                        )
                                    }
                                  : undefined,
                        fork:
                            e.name === 'CSProtoBattleInfoReduce'
                                ? this.store.layoutVersion === 5
                                    ? forkV5Report
                                    : (base) => forkBattleReport(base)
                                : deferredMessages.has(e.name)
                                  ? (base) => forkAchievementSources(base, forkWithoutPets(base), true)
                                  : undefined,
                        ...(combatNotice && {
                            defer: true,
                            logDeferred: true,
                            persistWhen: (draft, base) => persistCombatNotice(draft, base, summonNotice),
                            fork: forkCombatNotice,
                        }),
                    }),
                ),
            ),
        )
    }
    closeFoodSession(session, disconnectedAt) {
        if (!session?.entered || !session.id) return
        const now = disconnectedAt ?? this.clock()
        const farmDue = (state) => farmDepartureDue(this.tables, state, now, this.homeAutomationPolicy)
        const due = this.store.read(
            session.id,
            (state) =>
                !!state.heroFood ||
                !!state.mountNoFoodRuntime ||
                farmDue(state) ||
                Object.values(state.combat?.friendlyPets ?? {}).some((row) => row.alive_state === 1),
            { cacheKey: session },
        )
        if (!due) return
        this.store.transact(session.id, 0, (state) => {
            const c = {
                state,
                tables: this.tables,
                now,
                combatSessionId: session.token,
                pushBefore: () => {},
            }
            observeMountNoFood(c)
            delete state.mountNoFoodRuntime
            leaveHeroFoodSession(c)
            settleFriendlyPetLife(c, { leave: true })
            if (farmDue(state)) checkpointFarmDeparture(state, now)
        })
    }
    tick(id, session) {
        const packets = finishMealAnimations(
            this,
            session,
            withPetAcquisitionRequest(() => this.tickRaw(id, session)),
        )
        return this.syncOptimization && session ? optimizeSyncPackets(this.protocol, session, packets, 'tick') : packets
    }
    tickCombatEnergy(id, session) {
        if (!session?.entered || session.npcArenaTick) return []
        const now = this.clock(),
            ms = this.arenaTime(now)
        if (session.combatEnergyWakeMs > ms) return []
        const at = this.store.read(id, (state) => nextCombatEnergyAt(this.tables, state, ms), { cacheKey: session })
        // Recheck inactive/full actors at most once per second; accepted RPCs
        // invalidate this scalar deadline immediately after their transaction.
        session.combatEnergyWakeMs = at > ms ? Math.min(at, ms + 1000) : ms + 1000
        if (!at || at > ms) return []
        session.combatEnergyWakeMs = 0
        const packets = this.store.transact(
            id,
            0,
            (state) => {
                const output = []
                tickCombatRecovery({
                    state,
                    tables: this.tables,
                    now,
                    arena_now_ms: ms,
                    push: (name, value) => output.push(this.packet(name, value)),
                })
                return output
            },
            { defer: true, fork: forkCombatEnergyState },
        )
        return this.syncOptimization ? optimizeSyncPackets(this.protocol, session, packets, 'tick') : packets
    }
    // Timer callbacks bypass dispatch's statePacket projection. Both the
    // fine-grained arena tick and maintenance must send client pet profiles.
    runArenaTimer(id, state, now, ms, memoryDraft, output) {
        const push = (name, value) => {
            if (name === 'CSProtoPetInfoSync')
                value = petSyncPresentation(this.tables, state, value, this.protocol, {
                    profilesOnly: !!value?.pet_infos?.pets && !value.record_pets,
                })
            output.push(this.packet(name, value))
        }
        return tickNpcArena({
            id,
            state,
            tables: this.tables,
            now,
            arena_now_ms: ms,
            randomInt: this.rng,
            memoryDraft,
            pushBefore: push,
            push,
        })
    }
    tickArena(id, session) {
        const now = this.clock(),
            ms = this.arenaTime(now),
            exact = ms / 1000
        if (session?.npcArenaWakeMs > ms) return []
        const check = this.store.read(id, (state) => {
            const run = state.combat?.npcDuel,
                phase = state.multiCampaign?.arena_status,
                wallAt = arenaWallDeadline(state)
            const active =
                !!run &&
                run.map_id === state.world.map_id &&
                (([3, 4, 5, 6].includes(phase) &&
                    (!run.pause ||
                        run.summon_perform ||
                        (phase === 4 && (run.scores[1] <= 0 || run.scores[2] <= 0)))) ||
                    Number.isFinite(wallAt)) &&
                run.entities_sent !== false &&
                state.kiboDuelLoadingCompleteAt !== undefined
            const deadline =
                phase === 3
                    ? run?.first_until
                    : phase === 6
                      ? run?.result
                          ? run.exit_at
                          : run?.intro_until
                      : phase === 5
                        ? run?.exit_at
                        : undefined
            return {
                active,
                due: active && npcArenaTickDue(state, exact),
                wake:
                    active && (Number.isFinite(deadline) || Number.isFinite(wallAt))
                        ? Math.min(Number.isFinite(deadline) ? secondsToArenaMs(deadline) : Infinity, wallAt)
                        : 0,
            }
        })
        if (session) {
            session.npcArenaTick = check.active
            session.npcArenaWakeMs = !check.due && check.active ? check.wake : 0
        }
        if (!check.due) return []
        const packets = this.store.transact(
            id,
            0,
            (state) => {
                const output = []
                const settled = this.runArenaTimer(id, state, now, ms, true, output)
                if (settled?.result === 1)
                    this.activities.nday(state, now, (data) => output.push(this.packet('SCProtoNDayInfoSync', data)))
                return output
            },
            {
                defer: true,
                fork: forkNpcArenaRuntime,
                persistWhen: (draft, base) =>
                    (!!draft.combat?.npcDuel?.result && !base.combat?.npcDuel?.result) ||
                    (draft.npcFirstElementProgress?.revision ?? 0) !== (base.npcFirstElementProgress?.revision ?? 0),
            },
        )
        if (session) this.trackArenaTick(session, 0, packets)
        return this.syncOptimization && session ? optimizeSyncPackets(this.protocol, session, packets, 'tick') : packets
    }
    tickRaw(id, session) {
        const now = this.clock()
        const rollover = this.prepareDayChange(session, id, now)
        const packets = withCultRankSource(this.activities.cultRankReader, () => this.tickRequest(id, session, now))
        if (session?.calendarMaintenancePending && this.abyssTickOwners.get(id) === session)
            session.calendarMaintenancePending = false
        return rollover ? rollover(packets) : packets
    }
    // The timer and local requests consult the same read-only deadlines.
    // Settlement still runs on the original transaction and clock.
    maintenancePlan(current, session, id, now, arenaNowMs, token) {
        const exact = arenaNowMs / 1000
        requireProductionWorkModel(current, this.productionWorkPolicy)
        const achievementReady = achievementSourcesDue(current, this.tables, now)
        const taskStuckReady = !!session?.entered && taskStuckDue(this.tables, current, now, session.token)
        const foodReady = !!session?.entered && heroFoodDue(current, now, session.token)
        const mountNoFoodReady = !!session?.entered && mountNoFoodDue(current, now, session.token)
        const emptyWorkReady = homeEmptyWorkDue(current, now)
        const petLifeReady = !!session?.entered && friendlyPetLifeDue(current, now, session.token)
        const sleeping = homeTimersSleeping(session, token, this.tables, this.productionWorkPolicy, now)
        const medicineReady = !sleeping && medicineDue(current, now)
        const breakReady = serverBreakDue(current, arenaNowMs)
        const energyReady = !!session?.entered && combatEnergyDue(this.tables, current, arenaNowMs)
        const entrustCorpseReady = !!session?.entered && entrustCorpsesDue(current, arenaNowMs)
        const ownsTimer = !!session?.entered && session.id === id && this.abyssTickOwners.get(id) === session
        const timerAt = session?.receivedAtMs ?? arenaNowMs
        const soloExpired = ownsTimer && soloTimeoutDue(this.tables, current, timerAt)
        const expiredChest = ownsTimer && expiredSoloChestStage(this.tables, current, now)
        const waveExpired = ownsTimer && storyWaveTimeoutDue(current, timerAt)
        const cultExpired = ownsTimer && cultTimeoutDue(current, timerAt)
        const expiringThrows = ownsTimer && dueCatchThrows(session, current, timerAt)
        const timedItemsReady = ownsTimer && staminaItemsDue(this.tables, current, now)
        const monthlyMailReady = ownsTimer && monthlyNoticeDue(this.tables, current, now)
        const worldCollectionReady = worldDailyCollectionsDue(current, now)
        const presentedWorld = current.world.map_load_finished,
            currentTransition = current.world.scene_transition,
            bossWorldReady =
                current.world.client_loaded === true ||
                (presentedWorld?.map_id === current.world.map_id &&
                    Number.isSafeInteger(presentedWorld.time) &&
                    presentedWorld.time >=
                        (currentTransition?.to_map_id === current.world.map_id ? currentTransition.started_at : 0)),
            bossRespawnReady = !!session?.entered && bossWorldReady && worldBossRespawnDue(current, now),
            normalRespawnReady = !!session?.entered && bossWorldReady && worldEnemyRespawnDue(current, now),
            rareReady =
                !!session?.entered && bossWorldReady && weeklyRareDue(this.tables, current, now, session.refreshLocks),
            massKiboReady = !!session?.entered && bossWorldReady && massKiboDue(this.tables, current, now),
            jiyiReady = !!session?.entered && jiyiDue(this.tables, current, now),
            homeHallReady = !!session?.entered && homeHallDue(this.tables, current),
            bonusAwardReady = !!session?.entered && bonusAwardsDue(this.tables, current),
            loginGiftReady = !!session?.entered && loginGiftsDue(this.tables, current, now)
        const rebornDoorReady = !!session?.entered && bossWorldReady && this.rebornDoors.due(current, now)
        const homeDue =
                !sleeping &&
                (productionDue(current, now) ||
                    (this.productionWorkPolicy &&
                        productionWorkDue(this.tables, current, now, this.productionWorkPolicy))),
            perennialReady = perennialWaterDue(this.tables, current, now),
            dnaReady = dnaTreesDue(this.tables, current, now),
            ranchReady = !sleeping && ranchDue(this.tables, current, now),
            collectionReady = !sleeping && collectionDue(current, now),
            automationReady = !sleeping && homeAutomationDue(current, now, this.homeAutomationPolicy),
            exchangeReady = !sleeping && homeExchangeDue(this.tables, current, now),
            simpleDue = simpleProductionDue(current, now),
            dormDue = dormDayDue(this.tables, current, now),
            activityDue = this.activities.due(current, now),
            cultPreparationReady = cultTrialPreparationDue(this.tables, this.activities, current, now),
            dailyActiveDue =
                activePeriodDue(this.tables, current, now) ||
                (ownsTimer && (session.calendarMaintenancePending || now >= session.nextDayAt)),
            weeklyReady = weeklyQuotaDue(this.tables, current, now) || crisisKeysDue(this.tables, current, now),
            arenaDue = npcArenaTickDue(current, exact),
            abyssDue = ownsTimer && abyssClockDue(this.tables, current, now, timerAt),
            progress =
                !!expiringThrows ||
                monthlyMailReady ||
                taskStuckReady ||
                achievementReady ||
                entrustCorpseReady ||
                !!expiredChest ||
                !!soloExpired ||
                !!waveExpired ||
                !!cultExpired ||
                timedItemsReady ||
                emptyWorkReady ||
                mountNoFoodReady ||
                rebornDoorReady ||
                dnaReady ||
                bossRespawnReady ||
                normalRespawnReady ||
                rareReady ||
                massKiboReady ||
                jiyiReady ||
                homeHallReady ||
                bonusAwardReady ||
                loginGiftReady ||
                worldCollectionReady ||
                foodReady ||
                petLifeReady ||
                medicineReady ||
                homeDue ||
                ranchReady ||
                collectionReady ||
                automationReady ||
                exchangeReady ||
                simpleDue ||
                dormDue ||
                activityDue ||
                cultPreparationReady ||
                dailyActiveDue ||
                weeklyReady ||
                !!abyssDue
        if (!progress && !energyReady && !arenaDue && !breakReady && !perennialReady) {
            if (token && !sleeping)
                scheduleHomeTimers(
                    session,
                    token,
                    this.tables,
                    this.productionWorkPolicy,
                    current,
                    now,
                    current.homeExchange ? exchangeClock(this.tables, now).settleAt : Infinity,
                )
            return
        }
        return {
            expiringThrows,
            monthlyMailReady,
            taskStuckReady,
            achievementReady,
            energyReady,
            entrustCorpseReady,
            expiredChest,
            soloExpired,
            waveExpired,
            cultExpired,
            timedItemsReady,
            emptyWorkReady,
            mountNoFoodReady,
            rebornDoorReady,
            bossRespawnReady,
            normalRespawnReady,
            rareReady,
            massKiboReady,
            jiyiReady,
            homeHallReady,
            bonusAwardReady,
            loginGiftReady,
            worldCollectionReady,
            foodReady,
            petLifeReady,
            medicineReady,
            homeDue,
            ranchReady,
            collectionReady,
            automationReady,
            exchangeReady,
            simpleDue,
            dormDue,
            activityDue,
            cultPreparationReady,
            dailyActiveDue,
            weeklyReady,
            arenaDue,
            abyssDue,
            breakReady,
            perennialReady,
            dnaReady,
            durable: progress || !!npcArenaOutcome(current, exact),
        }
    }
    tickRequest(id, session, now = this.clock()) {
        const arenaNowMs = this.arenaTime(now),
            current = this.store.read(id, (state) => state, { cacheKey: session }),
            token = session && this.store.layoutVersion === 5 && this.store.readCacheToken?.(id),
            plan = this.maintenancePlan(current, session, id, now, arenaNowMs, token),
            staminaReady =
                session?.entered &&
                session.id === id &&
                this.abyssTickOwners.get(id) === session &&
                staminaTimerDue(this.tables, current, now, session, token)
        // Pre-encode both packets before committing a new rotation ledger.
        let refresh, watch, shopClock, shopPacket, carry
        if (session?.entered && now >= session.shopRefreshAt && this.abyssTickOwners.get(id) === session) {
            shopClock = this.shops.catalog.refreshCalendar(now)
            if (shopClock.payload.data.length) shopPacket = this.packet('SCProtoShopRefreshTimeNtf', shopClock.payload)
        }
        if (session?.entered && now >= session.abyssRotationWatch?.next && this.abyssTickOwners.get(id) === session) {
            watch = abyssRotationWatch(this.tables, now)
            carry = rotationCarry(this.tables, current.abyss, activeAbyssRotation(this.tables, now))
            const data = abyssDataSnapshot(this.tables, current, now, undefined, carry)
            refresh = []
            // 11455 removes rotation teams. A clock extension alone must
            // preserve them. 11450 replaces the actual list of levels.
            if (watch.id !== session.abyssRotationWatch.id)
                refresh.push(this.packet('SCProtoAbyssGlobalView', abyssRotationView(data)))
            refresh.push(this.packet('SCProtoAbyssData', abyssWireData(data)))
        }
        if (!plan && !carry) {
            if (staminaReady) {
                const packets = this.store.transact(
                    id,
                    0,
                    (state) => {
                        const attrs = tickStamina(this.tables, state, now)
                        return attrs.length ? [this.packet('CSProtoSyncPlayerData', { attr_infos: { attrs } })] : []
                    },
                    { defer: true, fork: forkStaminaState },
                )
                ;(refresh ??= []).push(...packets)
            }
            if (watch) session.abyssRotationWatch = watch
            if (shopClock) session.shopRefreshAt = shopClock.next
            if (shopPacket) (refresh ??= []).push(shopPacket)
            return refresh ?? []
        }
        const {
            expiringThrows,
            monthlyMailReady,
            taskStuckReady,
            achievementReady,
            energyReady,
            entrustCorpseReady,
            expiredChest,
            soloExpired,
            waveExpired,
            cultExpired,
            timedItemsReady,
            emptyWorkReady,
            mountNoFoodReady,
            rebornDoorReady,
            bossRespawnReady,
            normalRespawnReady,
            rareReady,
            massKiboReady,
            jiyiReady,
            homeHallReady,
            bonusAwardReady,
            loginGiftReady,
            worldCollectionReady,
            foodReady,
            petLifeReady,
            medicineReady,
            homeDue,
            ranchReady,
            collectionReady,
            automationReady,
            exchangeReady,
            simpleDue,
            dormDue,
            activityDue,
            cultPreparationReady,
            dailyActiveDue,
            weeklyReady,
            arenaDue,
            abyssDue,
            breakReady,
            perennialReady,
            dnaReady,
            durable: planDurable,
        } = plan ?? {}
        // A shared maintenance transaction must own the resource attributes.
        const durable = planDurable || staminaReady || !!carry
        let publishThrows
        const result = this.store.transact(
            id,
            0,
            (state) => {
                const packets = [],
                    priorJourney = journeyVisibility(state),
                    eggRevision = state.eggRevision || 0,
                    beforeCultRankRevision = state.cultRankRevision ?? 0,
                    petRevision = state.petRevision || 0,
                    handbookBonusesBefore = readDraftField(state, 'petHandbookBonuses')
                if (expiringThrows)
                    publishThrows = tickCatchThrows(
                        this,
                        session,
                        state,
                        session.receivedAtMs ?? arenaNowMs,
                        expiringThrows,
                        packets,
                    )
                if (monthlyMailReady && deliverMonthlyNotice(this.tables, state, now)) {
                    const delta = mailboxLegacyPush(this.tables, state, now)
                    if (delta) packets.push(this.packet('SCProtoMailboxDelta', delta))
                }
                if (taskStuckReady)
                    observeTaskStuck({
                        state,
                        tables: this.tables,
                        now,
                        combatSessionId: session.token,
                        push: (name, data) => packets.push(this.packet(name, data)),
                    })
                const expired = timedItemsReady && settleStaminaItems(this.tables, state, now)
                if (expired) {
                    prepareStamina(this.tables, state, now)
                    packets.push(
                        this.packet('CSProtoSyncPlayerData', {
                            attr_infos: state.player.attr_infos,
                            sbag_infos: { items: expired.expire_items.map((item) => ({ ...item, itemnum: 0 })) },
                        }),
                        this.packet('CSProtoItemExpireChangeNtf', expired),
                    )
                } else if (staminaReady) {
                    const attrs = tickStamina(this.tables, state, now)
                    if (attrs.length) packets.push(this.packet('CSProtoSyncPlayerData', { attr_infos: { attrs } }))
                }
                if (waveExpired && expireStoryWaves(state, waveExpired))
                    packets.push(this.packet('CSProtoCampaignInfoSync', storyCampaignSnapshot(state)))
                if (cultExpired) {
                    const push = (name, value) => packets.push(this.packet(name, value))
                    expireCultTrialRequest({
                        state,
                        tables: this.tables,
                        activityCatalog: this.activities,
                        session,
                        id,
                        now,
                        arena_now_ms: arenaNowMs,
                        receivedAtMs: cultExpired,
                        push,
                        pushBefore: push,
                    })
                }
                if (soloExpired && expireSoloCampaign(this.tables, state, soloExpired))
                    syncEntrust(
                        {
                            id,
                            state,
                            tables: this.tables,
                            now,
                            arena_now_ms: arenaNowMs,
                            pushBefore: (name, value) => packets.push(this.packet(name, value)),
                        },
                        state.entrust.run,
                    )
                if (expiredChest)
                    syncClosedChest(
                        {
                            id,
                            state,
                            tables: this.tables,
                            now,
                            push: (name, value) => packets.push(this.packet(name, value)),
                        },
                        expiredChest,
                        true,
                    )
                if (entrustCorpseReady)
                    flushEntrustCorpses({
                        id,
                        state,
                        now,
                        arena_now_ms: arenaNowMs,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (rebornDoorReady)
                    this.rebornDoors.refresh({
                        id,
                        state,
                        tables: this.tables,
                        now,
                        randomInt: this.rng,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (worldCollectionReady)
                    refreshWorldDailyCollections({
                        id,
                        state,
                        refreshLocks: session?.refreshLocks,
                        tables: this.tables,
                        now,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (bossRespawnReady)
                    refreshWorldBossRespawns({
                        id,
                        state,
                        tables: this.tables,
                        now,
                        arena_now_ms: arenaNowMs,
                        combatSessionId: session.token,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (normalRespawnReady)
                    refreshWorldEnemyRespawns({
                        id,
                        state,
                        tables: this.tables,
                        now,
                        arena_now_ms: arenaNowMs,
                        randomInt: this.rng,
                        combatSessionId: session.token,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (rareReady)
                    prepareWeeklyRareKibo({
                        id,
                        state,
                        refreshLocks: session.refreshLocks,
                        tables: this.tables,
                        now,
                        arena_now_ms: arenaNowMs,
                        randomInt: this.rng,
                        combatSessionId: session.token,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (loginGiftReady)
                    grantLoginGifts({
                        state,
                        tables: this.tables,
                        now,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (bonusAwardReady)
                    grantOwedBonusAwards({
                        state,
                        tables: this.tables,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (homeHallReady)
                    refreshHomeHall({
                        state,
                        tables: this.tables,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (jiyiReady)
                    refreshJiyi({
                        id,
                        state,
                        tables: this.tables,
                        now,
                        randomInt: this.rng,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (massKiboReady)
                    refreshMassKibo({
                        id,
                        state,
                        tables: this.tables,
                        now,
                        randomInt: this.rng,
                        combatSessionId: session.token,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (foodReady)
                    settleHeroFood({
                        state,
                        now,
                        combatSessionId: session.token,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (mountNoFoodReady) {
                    const context = {
                        state,
                        tables: this.tables,
                        now,
                        combatSessionId: session.token,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    }
                    if (observeMountNoFood(context)) notifyConditionAchievements(context, 'mount-no-food')
                }
                if (petLifeReady)
                    settleFriendlyPetLife({
                        state,
                        tables: this.tables,
                        now,
                        combatSessionId: session.token,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (perennialReady) {
                    const changed = refreshPerennialWater(this.tables, state, now)
                    if (changed.length)
                        packets.push(
                            this.packet('CSProtoHomeSync', {
                                home_builds: changed.map((build) => cropStagePresentation(this.tables, state, build)),
                            }),
                        )
                }
                if (dnaReady) {
                    const changed = refreshDnaTrees(this.tables, state, now)
                    if (changed.length)
                        packets.push(
                            this.packet('CSProtoHomeSync', {
                                home_builds: changed.map((build) => cropStagePresentation(this.tables, state, build)),
                            }),
                        )
                }
                if (energyReady)
                    tickCombatRecovery({
                        state,
                        tables: this.tables,
                        now,
                        arena_now_ms: arenaNowMs,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (breakReady)
                    tickServerBreaks({
                        state,
                        tables: this.tables,
                        combatSessionId: session?.token,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                        now,
                        arena_now_ms: arenaNowMs,
                        push: (name, value) => packets.push(this.packet(name, value)),
                    })
                if (cultPreparationReady)
                    reconcileCultTrialPreparation({
                        id,
                        state,
                        tables: this.tables,
                        activityCatalog: this.activities,
                        now,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                // An idle client opening the weekly page must see the new quota.
                // This enters a durable transaction once per actual epoch only;
                // ordinary ticks and every skill/movement stay outside it.
                if (weeklyReady) {
                    const attrs = prepareCrisisKeys(this.tables, state, now)
                    if (prepareWeeklyQuota(this.tables, state, now))
                        attrs.push(state.player.attr_infos.attrs.find((r) => r.attr_id === 104))
                    if (attrs.length) packets.push(this.packet('CSProtoSyncPlayerData', { attr_infos: { attrs } }))
                }
                if (carry) applyRotationCarry(state, carry)
                if (abyssDue)
                    expireAbyssTimeout(
                        {
                            id,
                            state,
                            tables: this.tables,
                            now,
                            receivedAtMs: session?.receivedAtMs ?? arenaNowMs,
                            arena_now_ms: arenaNowMs,
                            push: (name, value) => packets.push(this.packet(name, value)),
                        },
                        abyssDue,
                    )
                const petFavorChanged = dailyActiveDue && refreshSpentPetFavor(this.tables, state, now)
                if (dailyActiveDue) {
                    const reset = refreshFightFavor(this.tables, state, now)
                    if (reset.length && !dormDue)
                        packets.push(this.packet('CSProtoSyncPlayerData', { heros_info: { heros: reset } }))
                    observeActiveSession(this.tables, state, now)
                    const calendarContext = {
                        tables: this.tables,
                        state,
                        now,
                        pushBefore: (name, data) => packets.push(this.packet(name, data)),
                    }
                    notifyActive(calendarContext)
                    notifyBattlePassTasks(calendarContext)
                }
                const arenaResult = arenaDue && this.runArenaTimer(id, state, now, arenaNowMs, !durable, packets)
                if (dormDue) {
                    packets.push(this.packet('SCProtoHomeHeroStoryInfoNtf', dormTopics(this.tables, state, now)))
                    packets.push(
                        this.packet('CSProtoSyncPlayerData', {
                            basic_info: state.player.basic_info,
                            heros_info: state.player.heros_info,
                        }),
                    )
                }
                syncMedicineExpiry({ state, now, pushBefore: (name, value) => packets.push(this.packet(name, value)) })
                const medicineCleanup = personalBuffFrames(takeMedicineCleanupPayload(state)).map((value) =>
                    this.packet('CSProtoWorldBuffSync', value),
                )
                packets.unshift(...medicineCleanup)
                // A late tick can contain both depletion and the actual
                // warehouse stop. Observe their receipt before settling either.
                const emptyWorkRevision = state.homeEmptyWorkProgress?.revision ?? 0
                const mealTaskRevision = state.taskWorkFoodWitnessRevision ?? 0
                const meals =
                    session?.entered && (automationReady || homeDue || collectionReady || ranchReady)
                        ? new Map()
                        : undefined
                // Process meals on their own deadlines before the final queue
                // projection. Release finished workers only after both settle.
                const automation =
                        this.homeAutomationPolicy && (automationReady || homeDue || collectionReady || ranchReady),
                    automated =
                        automation &&
                        this.settleTimedHome(
                            state,
                            now,
                            homeClientDriven(this.tables, state, session),
                            meals,
                            session?.homeMealStart,
                        ),
                    work =
                        (homeDue || automated?.restocked) && this.productionWorkPolicy
                            ? (automated?.productionAtNow ??
                              this.reviewProduction(state, now, 'settle', undefined, meals))
                            : null,
                    productionChanged = work ? work.homeChanged : homeDue && refreshProduction(state, now),
                    productionPetChanged = !!work?.petChanged,
                    dispatched =
                        automation &&
                        reconcileHomeAutomation(this.tables, state, now, this.homeAutomationPolicy, {
                            clientDriven: homeClientDriven(this.tables, state, session),
                            meals,
                        }),
                    automationChanged = dispatched || !!automated?.homeChanged || !!automated?.petChanged
                if (dispatched && this.productionWorkPolicy)
                    this.reviewProduction(state, now, 'reconcile', undefined, meals)
                // Calendar rollover already includes this tick's new trees and
                // NPC wins. Animation frames and repeated EXIT do not count.
                if (activityDue || automated?.plantedTrees || arenaResult?.result === 1) {
                    const pushBefore = (name, value) => packets.push(this.packet(name, value))
                    if (automated?.plantedTrees)
                        notifyJourney({ state, tables: this.tables, now, pushBefore }, 'FieldPlant')
                    if (activityDue) this.activities.notify({ id, state, now, pushBefore })
                    else this.activities.nday(state, now, (data) => pushBefore('SCProtoNDayInfoSync', data))
                }
                // A queued job or a timed farm, ranch or gathering worker can
                // consume the last qualifying meal. Publish the final state once.
                const mealTaskChanged = (state.taskWorkFoodWitnessRevision ?? 0) !== mealTaskRevision
                if (mealTaskChanged) {
                    refreshTaskProgress(this.tables, state, session?.worldGridActive)
                    const tasks = state.tasks.filter(
                        (task) =>
                            taskVisibleAtLevel(this.tables, state, task) &&
                            task.task_id !== state.pendingTaskStorySync?.task_id,
                    )
                    if (tasks.length) packets.push(this.packet('CSProtoTaskSync', { tasks }))
                }
                if (exchangeReady) {
                    const receiptBefore = state.homeExchange?.settlementReceipt,
                        context = {
                            state,
                            tables: this.tables,
                            now,
                            randomInt: this.rng,
                            pushBefore: (name, value) => packets.push(this.packet(name, value)),
                        }
                    prepareHomeTrading(context)
                    if (receiptBefore !== state.homeExchange?.settlementReceipt) {
                        notifyJourney(context, 'SaleSettlement')
                        notifyAchievements(context)
                    }
                }
                const ranchChanged =
                    ranchReady && !automated?.changed && settleRanches(this.tables, state, now, this.rng)
                const collectionChanged =
                    collectionReady && !automated?.changed && settleCollections(this.tables, state, now, this.rng)
                const workStateChanged =
                    (homeDue || ranchReady || collectionReady || emptyWorkReady || automationReady) &&
                    refreshHomeWorkState(this.tables, state, now, session?.token)
                if ((state.homeEmptyWorkProgress?.revision ?? 0) !== emptyWorkRevision || emptyWorkReady)
                    notifyConditionAchievements(
                        {
                            state,
                            tables: this.tables,
                            now,
                            pushBefore: (name, value) => packets.push(this.packet(name, value)),
                        },
                        'home-empty-work',
                    )
                if (
                    productionChanged ||
                    productionPetChanged ||
                    petFavorChanged ||
                    ranchChanged ||
                    collectionChanged ||
                    automationChanged ||
                    workStateChanged
                ) {
                    if ((state.eggRevision || 0) !== eggRevision)
                        packets.push(
                            this.packet('CSProtoPetEggInfoSync', {
                                ...releaseFields(state, 'egg', now, this.releaseResetHour),
                                ...hatchCardSyncFields(this.tables, state),
                                egg_infos: { eggs: state.petEggs || [] },
                            }),
                        )
                    if (productionChanged || ranchChanged || collectionChanged || automationChanged)
                        packets.push(this.packet('CSProtoHomeSync', homePayload(this.tables, state)))
                    if ((state.petRevision || 0) !== petRevision) {
                        // Timer updates edit workers and daily favor in place. Do not open
                        // and encode every boxed pet before delta filtering.
                        const edited =
                            this.syncOptimization &&
                            session?.entered &&
                            !mealTaskChanged &&
                            !hiddenTaskPetGuids(this.tables, state).length
                                ? editedPetProfiles(state)
                                : undefined
                        packets.push(
                            this.packet(
                                'CSProtoPetInfoSync',
                                petSyncPresentation(
                                    this.tables,
                                    state,
                                    {
                                        ...releaseFields(state, 'pet', now, this.releaseResetHour),
                                        record_pets: state.recordPets ?? [],
                                        pet_infos: { pets: edited ?? petView(state) },
                                    },
                                    this.protocol,
                                    { profilesOnly: !!edited },
                                ),
                            ),
                        )
                    }
                }
                if (meals?.size) packets.push(...mealPackets(this, state, session, now, meals))
                if (simpleDue) {
                    // A tick has no request inventory snapshot. Capture the
                    // actual writes, including the last amount of a shared stack.
                    const grantedStacks = new Map(),
                        grantedOrnaments = []
                    const settled = settleSimpleProducts(this.tables, state, now, { grantedStacks, grantedOrnaments })
                    if (settled.changed) {
                        if (settled.formula) packets.push(this.packet('CSProtoHomeSync', { formula: settled.formula }))
                        // Observe actual held stock before a later catch-card
                        // reservation can consume it. This uses the same tick
                        // transaction; unchanged/other-category ticks do not scan.
                        if (hasCaptureCardReward(this.tables, settled.rewards))
                            notifyAchievements({
                                tables: this.tables,
                                state,
                                now,
                                pushBefore: (name, value) => packets.push(this.packet(name, value)),
                            })
                        if (grantedOrnaments.length)
                            packets.push(
                                this.packet('CSProtoUpdateOrnament', {
                                    ornaments: grantedOrnaments,
                                    guid: [],
                                    smelt_num: state.ornamentSmeltNum ?? 0,
                                }),
                            )
                        // Current quick recipes yield items or ornaments. Keep
                        // the previous fallback for other saved reward kinds.
                        if (settled.rewards.some((row) => row.itemtype !== 3 && row.itemtype !== 15))
                            packets.push(
                                this.packet('CSProtoSyncPlayerData', {
                                    sbag_infos: state.player.sbag_infos,
                                    basic_info: state.player.basic_info,
                                    attr_infos: state.player.attr_infos,
                                }),
                            )
                        else if (grantedStacks.size)
                            packets.push(
                                this.packet('CSProtoSyncPlayerData', {
                                    sbag_infos: { items: [...grantedStacks.values()] },
                                }),
                            )
                        notifyJourney(
                            {
                                tables: this.tables,
                                state,
                                now,
                                pushBefore: (name, value) => packets.push(this.packet(name, value)),
                            },
                            'SimpleProductFinish',
                        )
                        packets.push(
                            this.packet(
                                'CSProtoSimpleProductFinish',
                                simpleProductSnapshot(state, this.tables, settled),
                            ),
                        )
                        const updated = refreshTaskProgress(this.tables, state, session?.worldGridActive)
                        const visible = updated.filter(
                            (task) =>
                                taskVisibleAtLevel(this.tables, state, task) &&
                                task.task_id !== state.pendingTaskStorySync?.task_id,
                        )
                        if (visible.length) packets.push(this.packet('CSProtoTaskSync', { tasks: visible }))
                    }
                }
                if ((state.petRevision || 0) !== petRevision) {
                    preparePetHandbook(this.tables, state)
                    const handbook = takePetHandbookSync(state, this.tables)
                    if (handbook) packets.push(this.packet('CSProtoPetHandbookInfoSync', handbook))
                    syncHandbookAttributes(
                        {
                            state,
                            tables: this.tables,
                            pushBefore: (name, data) => packets.push(this.packet(name, data)),
                        },
                        handbookBonusesBefore,
                    )
                }
                if ((state.cultRankRevision ?? 0) !== beforeCultRankRevision) {
                    notifyCultRankAchievements({
                        state,
                        tables: this.tables,
                        now,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                }
                const reportRewardsChanged = settlePetHandbookReports(this.tables, state)
                if (reportRewardsChanged) {
                    const acquisitionContext = {
                        id,
                        state,
                        tables: this.tables,
                        now,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    }
                    this.activities.notify(acquisitionContext)
                    notifyBattlePassTasks(acquisitionContext)
                }
                const reportPackets = takePetHandbookReports(this.tables, state, session?.petHandbookReportReady).map(
                    (value) => this.packet('SCProtoPetHandbookReportReward', value),
                )
                packets.unshift(...reportPackets)
                if (reportRewardsChanged) {
                    const handbook = takePetHandbookSync(state, this.tables)
                    if (handbook) packets.push(this.packet('CSProtoPetHandbookInfoSync', handbook))
                    packets.push(
                        this.packet('CSProtoSyncPlayerData', {
                            basic_info: state.player.basic_info,
                            attr_infos: state.player.attr_infos,
                            sbag_infos: state.player.sbag_infos,
                        }),
                    )
                }
                // A real maintenance producer can also grant home EXP. Reuse
                // the level edge; do not add a per-frame root/build scan.
                const starBuilds = durable ? refreshPendingFruitTreeStars(this.tables, state) : null
                if (starBuilds)
                    packets.push(
                        this.packet('CSProtoHomeSync', {
                            home_builds: starBuilds.map((build) => cropStagePresentation(this.tables, state, build)),
                        }),
                    )
                if (achievementReady)
                    notifyAchievements({
                        state,
                        tables: this.tables,
                        now,
                        pushBefore: (name, value) => packets.push(this.packet(name, value)),
                    })
                // Timed rewards and achievements can complete without a request.
                if (packets.length) {
                    const noticeId = this.protocol.byName.get('CSProtoAchievementFinishNotice').id
                    const handbookId = this.protocol.byName.get('CSProtoPetHandbookInfoSync').id
                    const points = packets.some((p) => p.id === noticeId)
                    const pets = packets.some((p) => p.id === handbookId)
                    if ((points || pets) && refreshCardStats(this.tables, state, { points, pets, heroes: false }))
                        packets.push(
                            this.packet('CSProtoSyncPlayerData', {
                                basic_info: { stand_plates: state.player.basic_info.stand_plates },
                            }),
                        )
                }
                const systemPlan =
                    readDraftField(state, 'systemUnlockProgress') === undefined
                        ? null
                        : this.systemUnlocks.observe(state)
                const delivered = this.systemUnlocks.deliver(state, packets, systemPlan, (name, value) =>
                    this.packet(name, value),
                )
                this.appendActivitySystemUnlock(delivered, state, id, now, systemPlan)
                this.appendJourneySystemUnlock(delivered, { state, tables: this.tables, now }, systemPlan?.ids ?? [])
                insertJourneyUnlock(this, delivered, priorJourney, state)
                notifyPamiSystemUnlock(
                    {
                        state,
                        tables: this.tables,
                        now,
                        push: (name, value) => delivered.push(this.packet(name, value)),
                    },
                    systemPlan?.ids ?? [],
                )
                return delivered
            },
            systemUnlockPersistence({
                achievementSources: this.store.layoutVersion === 5 && this.tables,
                skipUnchanged: achievementReady,
                defer: !durable,
                managedRows: durable,
                local: durable && this.store.layoutVersion === 5,
                fork: durable
                    ? undefined
                    : energyReady
                      ? (base) => forkCombatEnergyState(forkNpcArenaRuntime(base))
                      : forkNpcArenaRuntime,
                persistWhen: !durable
                    ? (draft, base) =>
                          energyReady ||
                          (!!draft.combat?.npcDuel?.result && !base.combat?.npcDuel?.result) ||
                          (draft.npcFirstElementProgress?.revision ?? 0) !==
                              (base.npcFirstElementProgress?.revision ?? 0)
                    : undefined,
            }),
        )
        publishThrows?.()
        if (shopClock) session.shopRefreshAt = shopClock.next
        if (shopPacket) result.push(shopPacket)
        if (!watch) return result
        session.abyssRotationWatch = watch
        // Expiring a running room may already have emitted the full list.
        // Keep its post-settlement state, preceded by the 11455 invalidation.
        const full = result.findIndex((packet) => packet.id === refresh.at(-1).id)
        if (full < 0) return [...result, ...refresh]
        if (refresh.length > 1) result.splice(full, 0, refresh[0])
        return result
    }
    loginPackets(state, session, r, frame, id, loginPetVitals) {
        const { packets, shared } = complete(this.loginStages(state, session, r, frame, id, loginPetVitals))
        return [...packets, ...shared()]
    }
    // `shared` reads what other players can change, so it comes last.
    *loginStages(state, session, r, frame, id, loginPetVitals) {
        resetCombatEnergyClock(state)
        repairEmptyCampaignRuntime(state)
        const now = this.clock()
        this.rebornDoors.project({
            state,
            tables: this.tables,
            now,
            id: session.id,
            randomInt: this.rng,
            combatSessionId: session.token,
        })
        const primeSoloChest = soloDungeonMember(state)?.battle_complete
        const activeDungeonPackets = () => {
            const run = state.entrust.run
            const snapshot = state.sharedTeamRun
                ? this.teamV2.runs.multiSnapshot({ id: session.id, state, now, combatSessionId: session.token })
                : entrustMultiSnapshot(run)
            const packets = []
            // Solo history was already published above. Lua replaces the
            // whole entry by dungeon ID on each 9512, including on a retry.
            if (state.sharedTeamRun) {
                const team = { ...snapshot }
                if (run.kind === 'material')
                    team.star = state.materialDungeonRecords?.[run.entrust_id]?.material_star ?? 0
                if (run.kind === 'weekly')
                    team.star = state.weeklyDungeonRecords?.[run.entrust_id]?.star ?? run.star_mask ?? 0
                packets.push(this.packet('CSProtoMultiCampaignInfoSync', { camp: [team] }))
            }
            if (primeSoloChest)
                packets.push(this.packet('CSProtoStaminaBoxSync', entrustChestSnapshot(this.tables, state, now)))
            packets.push(this.packet('CSProtoCurMultiCampaignInfoSync', currentEntrustMultiSnapshot(run, snapshot)))
            return packets
        }
        validateMedicineLedger(state)
        reconcileMedicine({ state, now, tables: this.tables })
        repairPetModelBindings(this.tables, state)
        const permanentSync = []
        repairHeroAccessorySlots(this.tables, state)
        pushPermanent(
            { id: session.id, state, now, pushBefore: (name, value) => permanentSync.push(this.packet(name, value)) },
            this.activities,
        )
        publishGrowupCredit(
            { state, pushBefore: (name, value) => permanentSync.push(this.packet(name, value)) },
            this.activities,
            true,
        )
        publishGrowupShop(
            { state, pushBefore: (name, value) => permanentSync.push(this.packet(name, value)) },
            this.activities,
            true,
        )
        const repeatRewards = []
        claimRepeatFirstPass({
            state,
            tables: this.tables,
            activityCatalog: this.activities,
            now,
            randomInt: this.rng,
            pushBefore: (name, value) => repeatRewards.push(this.packet(name, value)),
        })
        const expiredStaminaItems = settleStaminaItems(this.tables, state, now, true)
        prepareStamina(this.tables, state, now)
        const capturedAt = state.capturedDungeonQuotaAt
        if (capturedAt !== undefined && capturedAt < now) prepareWeeklyQuota(this.tables, state, capturedAt)
        prepareWeeklyQuota(this.tables, state, now)
        prepareCrisisKeys(this.tables, state, now, capturedAt)
        if (capturedAt !== undefined) delete state.capturedDungeonQuotaAt
        pruneItemShortcuts(state, now)
        yield
        observeJourney(this.tables, state, undefined, now)
        yield
        const novice = prepareNovicePack(this.tables, state, now).payload
        this.systemUnlocks.prepare(state)
        deliverMonthlyNotice(this.tables, state, now)
        preparePamiMail(this.tables, state, now)
        prepareSocialWheel(this.tables, state)
        prepareEscBackground(this.tables, state)
        // Keep the same millisecond anchor as live 9205. A reconnect in the
        // pause's first second must not rewind the campaign to the previous second.
        const clockAt = this.arenaTime(now)
        const materialClock = materialCampaignClockSnapshot(this.tables, state, now, clockAt)
        const cultClock = cultClockSnapshot(state, now, clockAt)
        const worldClock = worldCampaignClockSnapshot(this.tables, state, now, clockAt)
        const npcClock =
            state.combat?.npcDuel?.map_id === state.world.map_id
                ? npcArenaClockSnapshot({ state, now, arena_now_ms: clockAt })
                : null
        // Producers below may initialize home, activity and calendar facts.
        // Observe only after they finish, then encode at the original wire slot.
        // This removes both the entry-wide write watcher and a second pass on
        // the first ordinary request; no work is moved into another request.
        const achievementSlot = Symbol('achievement'),
            playerSlot = Symbol('player')
        const opened = openPageSnapshot(this.tables, state)
        const charge = starHealingSnapshot(this.tables)
        const globalLevel = worldLevelLogin(this.tables, state)
        const shopClock = this.shops.catalog.refreshCalendar(now)
        const ecologyPackets = []
        publishSceneEcology({
            state,
            now,
            tables: this.tables,
            randomInt: this.rng,
            pushBefore: (name, value) => ecologyPackets.push(this.packet(name, value)),
        })
        const packets = [
            this.packet('CSProtoEnterGameCallbackStart', {
                reconnect: !!r.reconnect,
                player_id: session.id,
                crc_rand_index: this.crcDelay,
                server_time: String(Date.now()),
                time_offset: '0',
            }),
            // Type3 begins full task recovery before any task snapshot; type2
            // would admit a replay-only reconnect and discard the new9853 data.
            // Current FullClientReconnect resets MainChannel.m_SeqNo to0.
            // This private delivery metadata resets only the server's matching
            // replay epoch, after the full response has encoded successfully.
            ...(r.reconnect
                ? [this.packet('CSProtoEnterGameType', { enter_type: 3 }, { resetRequestSequence: true })]
                : []),
            ...personalBuffFrames(medicineCleanupPayload(state, true)).map((value) =>
                this.packet('CSProtoWorldBuffSync', value),
            ),
            ...ecologyPackets,
            ...(globalLevel ? [this.packet('CSProtoWorldMapLevelSync', globalLevel)] : []),
            ...(emptySoloWorldBuffs(state) ? [this.packet('CSProtoWorldBuffSync', { forece_refresh: true })] : []),
            playerSlot,
        ]
        yield
        packets.push(
            ...(expiredStaminaItems ? [this.packet('CSProtoItemExpireChangeNtf', expiredStaminaItems)] : []),
            this.packet('CSProtoRedPointSync', redPointSnapshot(state)),
            ...(shopClock.payload.data.length ? [this.packet('SCProtoShopRefreshTimeNtf', shopClock.payload)] : []),
            // PageAbbysMain.OnPreOpen reads mode lists immediately after its
            // asynchronous11449 request. Prime the registered11450 consumer
            // after player entry, including reconnects, before the first page.
            this.packet('SCProtoAbyssData', abyssWireData(abyssDataSnapshot(this.tables, state, now))),
            ...(state.abyssRun?.map_id === state.world.map_id
                ? [
                      this.packet(
                          'SCProtoPausableClockSync',
                          abyssClockSnapshot(state, now, { bootstrap: true, nowMs: clockAt }),
                      ),
                  ]
                : []),
            ...(npcClock ? [this.packet('SCProtoPausableClockSync', npcClock)] : []),
            ...(materialClock ? [this.packet('SCProtoPausableClockSync', materialClock)] : []),
            ...(cultClock ? [this.packet('SCProtoPausableClockSync', cultClock)] : []),
            ...(worldClock ? [this.packet('SCProtoPausableClockSync', worldClock)] : []),
            this.packet('SCProtoWorldDifficultyInfo', worldDifficultySnapshot(this.tables, state)),
            this.packet('SCProtoShopGoodsTipSync', this.shops.tips.snapshot(state)),
            ...(state.trialGroup ||
            state.cultTrial?.heroes?.length ||
            state.cultTrialPreparation ||
            state.npcArenaTrialTrainer
                ? [this.packet('CSProtoTrialDatas', trialPayload(state))]
                : []),
            ...(state.abyssRun?.map_id === state.world.map_id
                ? [
                      this.packet('CSProtoAbyssHeroInfoSync', abyssActorInfo(state)),
                      this.packet('SCProtoAbyssDungeonInfoSync', abyssDungeonInfo(state)),
                  ]
                : []),
            ...(state.cultTrialPreparation
                ? [
                      this.packet('CSProtoHeroAttrInfoSync', {
                          heros: cultTrialPreparationAttributes(this.tables, state),
                      }),
                  ]
                : []),
            this.packet('CSProtoPetHandbookInfoSync', petHandbookSnapshot(state, undefined, this.tables)),
        )
        yield
        const petLogin = petSyncPresentation(this.tables, state, {
            // A single full packet completes the 1.1 catalog and evolution sync.
            full_begin: true,
            full_end: true,
            ...releaseFields(state, 'pet', now, this.releaseResetHour),
            record_pets: state.recordPets ?? [],
            lock_box_id: lockedPetBoxes(this.tables, state),
            pet_infos: { pets: state.pets },
        })
        if (loginPetVitals?.size) {
            // Project after retired profiles and task visibility are resolved.
            const bag = petLogin.pet_infos
            const removed = bag.guid?.length ? new Set(bag.guid) : null
            bag.fight_info = []
            for (const pet of bag.pets) {
                const info = loginPetVitals.get(pet.guid)
                if (info && !removed?.has(pet.guid)) bag.fight_info.push(info)
            }
        }
        packets.push(
            this.packet('CSProtoPetInfoSync', petLogin),
            this.packet('CSProtoPetEggInfoSync', {
                ...releaseFields(state, 'egg', now, this.releaseResetHour),
                ...hatchCardSyncFields(this.tables, state),
                egg_infos: { eggs: state.petEggs || [] },
            }),
            this.packet('CSProtoPetBoxInfoSync', {
                box_infos: state.petBoxes.filter((box) => box.box_name || box.special_flag || box.display_pos),
            }),
        )
        yield
        packets.push(
            this.packet('CSProtoPetSkinInfoSync', petSkinsSnapshot(this.tables, state)),
            this.packet('CSProtoKiboDuelGroupInfoSync', kiboDuelSnapshot(state, this.tables)),
            this.packet('CSProtoWorldExplorationSync', explorationSnapshot(state)),
            this.packet('SCProtoOculusSync', astraxiomSnapshot(this.tables, state)),
            this.packet('CSProtoWorldBossChestInfoSync', bossFirstChestInfo(this.tables, state)),
            ...(this.noviceTasks ? [this.packet('CSProtoNoviceTaskInfoSync', this.noviceTasks.initial(state))] : []),
            achievementSlot,
            this.packet('CSProtoOpenPageSync', { u32s: opened.pages }),
            ...(opened.conditions.length ? [this.packet('SCProtoConditionRecord', { u32s: opened.conditions })] : []),
            ...(charge ? [this.packet('CSProtoChargeSync', charge)] : []),
            this.packet('SCProtoJourneySync', journeySnapshot(this.tables, state, now, undefined, { entry: true })),
            this.packet('SCProtoBattlePassSync', battlePassSnapshot(this.tables, state, now)),
        )
        const activeInfo = initialActiveSnapshot(this.tables, state, now, (data) =>
            packets.push(this.packet('CSProtoActiveTaskComplete', data)),
        )
        packets.push(this.packet('CSProtoDailyActiveInfoSync', activeInfo))
        yield
        const camp = [
            ...materialCampaignSnapshot(this.tables, state),
            ...weeklyDungeonSnapshot(this.tables, state),
            ...withCrisisOpenings(this.tables, state, crisisDungeonSnapshot(this.tables, state).camp, now),
        ]
        const instances = entrustInstanceSnapshot(this.tables, state, undefined, camp)
        appendCultInstances(this.activities, state, instances)
        appendStoryInstances(this.tables, state, instances)
        packets.push(
            this.packet('CSProtoStandPlatesBagInfo', playerCardSnapshot(this.tables, state)),
            this.packet('SCProtoClothesInfoSync', clothesSnapshot(this.tables, state)),
            this.packet('SCProtoPresetWardrobeSync', { info_list: state.wardrobePresets ?? [] }),
            this.packet('SCProtoPresetClothesInfoSync', clothesPresetsSnapshot(this.tables, state)),
            this.packet('SCProtoHeroSkinMessageSync', heroSkinsSnapshot(this.tables, state)),
            this.packet('CSProtoAllEquipOrnamentSync', {
                ornaments: state.ornaments || [],
                smelt_num: state.ornamentSmeltNum || 0,
            }),
            this.packet('CSProtoRideMountInfo', mountPayload(this.tables, state)),
            this.packet('SCProtoVehicleDataSync', vehicleSnapshot(this.tables, state)),
            this.packet('CSProtoTeachInfoSync', { u32s: state.teachingRecords ?? [] }),
            this.packet('CSProtoEntrustInfoSync', entrustInfoSnapshot(state)),
            this.packet('CSProtoInstanceInfoSync', instances),
            this.packet('CSProtoRepeatEventSync', repeatSnapshot(state, this.activities, now)),
            this.packet('CSProtoRepeatEventTaskSync', repeatTaskSnapshot(this.tables, state, this.activities, now)),
            ...repeatRewards,
            this.packet('SCProtoDungeonMaterialInfoSync', materialDungeonSnapshot(state)),
            this.packet('CSProtoMultiCampaignInfoSync', { camp }),
            this.packet('CSProtoEntrustStarRewardSync', entrustStarRewardSnapshot(state)),
            ...(state.entrust?.run?.map_id === state.world.map_id
                ? [
                      ...(this.tables.find('world_city', state.world.map_id)?.type === 2
                          ? [
                                this.packet('CSProtoCurMultiCampaignInfoSync', {
                                    status: 1,
                                    dungeon_id: state.entrust.run.dungeon_id,
                                    star: 0,
                                    reward_claimed_num: 0,
                                }),
                                this.packet('CSProtoCampaignInfoSync', campaignSnapshot(state.entrust.run)),
                            ]
                          : [
                                this.packet(
                                    'CSProtoMultiCampaignBaseInfoSync',
                                    entrustMultiBaseSnapshot(this.tables, state, session.id, {
                                        sharedRuns: this.teamV2.runs,
                                        combatSessionId: session.token,
                                    }),
                                ),
                                ...activeDungeonPackets(),
                            ]),
                      this.packet(
                          'SCProtoMultiCampaignPlayerDmgInfoSync',
                          state.sharedTeamRun
                              ? this.teamV2.runs.damageSnapshot({
                                    id: session.id,
                                    state,
                                    now,
                                    combatSessionId: session.token,
                                })
                              : entrustDamageSnapshot(state, session.id),
                      ),
                      ...(primeSoloChest
                          ? []
                          : [this.packet('CSProtoStaminaBoxSync', entrustChestSnapshot(this.tables, state, now))]),
                  ]
                : []),
            ...(state.storyCampaign?.map_id === state.world.map_id
                ? [this.packet('CSProtoCampaignInfoSync', storyCampaignSnapshot(state, this.arenaTime(now)))]
                : []),
        )
        yield
        const taskData = taskSnapshot(this.tables, state)
        const needsActivity = taskData.tasks.some((task) => this.activities.guideByTask.get(task.task_id))
        if (!needsActivity) packets.push(this.packet('CSProtoTaskSync', taskData))
        packets.push(
            this.packet('CSProtoSyncCommonTimeConf', this.activities.commonTimes(now, state)),
            // PageGacha.CheckPool reads this cache before Created requests9700.
            // Publish after the calendar so its initial red dots see pool times.
            this.packet('CSProtoGachaData', this.gacha.snapshot(state)),
            ...this.activities
                .growupHistorySnapshots(state, now)
                .map((data) => this.packet('CSProtoActivityGrowUpEndQuerySync', data)),
            ...permanentSync,
        )
        yield
        const activitySnapshot = this.activities.snapshot(state, now, {
            id: session.id,
            freshEntry: id === this.protocol.byName.get('CSProtoEnterGame').id && !r.reconnect,
        })
        const sevenDay = this.activities.nday(state, now)
        // Reuse the visible cards. Do not prepare a new cycle or reroll
        // assignments while restoring a saved run on login or reconnect.
        for (const card of activitySnapshot.activitys) {
            if (!card.data?.grow_up?.cur_starting_id) continue
            const roster = this.activities.growupAssistants(card.id, state.activities[card.id].growup)
            packets.push(this.packet('CSProtoSyncGrowupTrainAssistCharData', roster))
        }
        packets.push(
            this.packet('CSProtoActivitySync', activitySnapshot),
            ...(needsActivity ? [this.packet('CSProtoTaskSync', taskData)] : []),
            this.packet('CSProtoShareFirstRewardSync', firstShareSnapshot(state)),
            this.packet('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(this.activities, state)),
            ...(state.cultTrial?.map_id === state.world.map_id
                ? [this.packet('CSProtoCampaignInfoSync', cultTrialSnapshot(state, { entering: true }))]
                : []),
            ...(sevenDay ? [this.packet('SCProtoNDayInfoSync', sevenDay)] : []),
            // 1.0 uses the new mailbox protocol family. Do not send the old
            // payload under a reused numeric ID or clear saved mail contents.
            ...(this.protocol.retiredNames?.has('CSProtoMailSync')
                ? []
                : [this.packet('CSProtoMailSync', { mails: state.mail })]),
            this.packet('CSProtoStorySync', { infos: { infos: state.storyIds || [] } }),
        )
        yield
        const homeHall = homeHallSnapshot(this.tables, state)
        packets.push(
            this.packet('CSProtoHomeSync', homePayload(this.tables, state, now)),
            ...(homeHall ? [this.packet('SCProtoHomeHallSync', homeHall)] : []),
            this.packet('CSProtoReputationInfo', reputationSnapshot(this.tables, state)),
        )
        yield
        packets.push(
            ...homeExchangeLoginData(
                this.tables,
                state,
                now,
                state.homeExchange?.board?.initialized && !state.homeExchange.marketUnavailable
                    ? exchangeOrderSnapshot(state)
                    : undefined,
            ).map(([name, value]) => this.packet(name, value)),
            this.packet('SCProtoHomeHeroStoryInfoNtf', dormTopics(this.tables, state, now)),
            ...(activeDormVisit(this.tables, state)
                ? [this.packet('SCProtoHomeDormReEnterNtf', { hero_id: state.home.dormVisit.hero_id })]
                : []),
            this.packet('CSProtoSimpleProductFinish', simpleProductSnapshot(state)),
            this.packet('SCProtoMonthlyCardInfoSync', monthlyPayload(state)),
            this.packet('SCProtoMallNovicePackSync', novice),
            this.packet('CSProtoPamiMailSync', pamiMailSnapshot(this.tables, state, now)),
            this.packet('SCProtoSocialEmoticonsSyncInfo', socialWheelSnapshot(this.tables, state)),
            this.packet('SCProtoEscBackgroundUnlockBgs', escBackgroundUnlockSnapshot(this.tables, state)),
            ...escBackgroundSnapshots(this.tables, state).map((value) =>
                this.packet('SCProtoEscBackgroundInfo', value),
            ),
        )
        yield
        // 1.1 hides inactive forms from the roster only after receiving this list.
        const heroForms = mainHeroFormSnapshot(this.tables, state),
            massKibo = massKiboSnapshot(this.tables, state),
            jiyi = jiyiSnapshot(this.tables, state, now)
        packets.push(
            this.packet('CSProtoReadHandbookInfoSync', {
                infos: Object.values(state.readingBooks ?? {}),
                send_type: 0,
            }),
            this.packet('CSProtoPlayableSync', playableSnapshot(state)),
            this.packet('CSProtoAllRouletteInfoSync', roulettePayload(state, now)),
            this.packet('CSProtoAllSnackBagInfoSync', snackBagsSnapshot(this.tables, state, now)),
            this.packet('CSProtoShortcutDataSync', shortcutSnapshot(state, now)),
            this.packet('CSProtoPhotoGraphTempletSync', photoTemplateSnapshot(state)),
            this.packet('CSProtoWorldMapMarkListSync', {
                ...worldMarkPayload(state),
                collect_ids: readDraftField(state, 'worldCollectedIds') ?? [],
                ...this.rebornDoors.snapshot(state),
            }),
            this.packet('CSProtoAnnouncementNotify', announcementSnapshot(this.announcementBaseUrl, now)),
            ...friendLoginSnapshots(state).map((data) => this.packet('CSProtoFriendSync', data)),
            ...(heroForms ? [this.packet('SCProtoMainHeroFormSync', heroForms)] : []),
            ...(massKibo ? [this.packet('SCProtoMassKiboSync', massKibo)] : []),
            ...(jiyi ? [this.packet('SCProtoJiyiPavillionSync', jiyi)] : []),
            this.packet('CSProtoChatEmojiSync', chatEmojiSnapshot(this.tables, state)),
            this.packet('SCProtoChatBubbleSync', chatBubbleSnapshot(this.tables, state)),
            this.packet('SCProtoChatBackgroundSync', chatBackgroundSnapshot(this.tables, state)),
            this.packet('CSProtoChatRoomSync', { chat_type: 2, sysId: String(state.chatWorldRoom ?? 1) }),
        )
        yield
        const shared = () => [
            this.packet('CSProtoChatListSync', chatSnapshots(this.store, state, session.id).list),
            this.packet('CSProtoChatMsgCntSync', chatSnapshots(this.store, state, session.id).counts),
            ...this.teamV2
                .loginSnapshots({ id: session.id, state, now, tables: this.tables })
                .map(({ name, value }) => this.packet(name, value)),
            ...(state.sharedTeamRun
                ? this.teamV2.runs
                      .settlementSnapshots({ id: session.id, state, now, combatSessionId: session.token })
                      .map((value) => this.packet('CSProtoMultiCampaignSetTeamOptionSync', value))
                : []),
        ]
        const tracked =
            this.store.layoutVersion === 5 &&
            !state.sharedTeamRun &&
            !state.multiCampaign &&
            !state.storyCampaign &&
            !state.cultTrial &&
            !state.abyssRun &&
            !state.entrust?.run &&
            !state.trialGroup
        packets[packets.indexOf(achievementSlot)] = this.packet(
            'CSProtoAchievementSync',
            achievementSnapshot(this.tables, state, now, undefined, tracked ? 'tracked' : false),
        )
        // Login can itself complete achievements. Keep 5001 at its
        // original wire position but encode only after 9900 is settled.
        refreshCardStats(this.tables, state, { appearances: true })
        packets[packets.indexOf(playerSlot)] = this.packet(
            id,
            {
                data: projectCurrentHeroes(this.tables, state, playerWithSoulStoryRecords(state)),
                reconnect: !!r.reconnect,
                time_zone: 8,
                time: now,
                time_msec: Date.now() % 1000,
                player_id: session.id,
                server_token: session.token,
                rc4_key: '',
                ntf_seq: r.ntf_seq || 0,
                req_seq: frame.seq,
                line_id: 0,
                server_id: 'LurukaPS',
                node_id: 'lurukaps-0',
                ...(this.globalZoneId && { global_zone_id: this.globalZoneId }),
            },
            { seq: frame.seq, pushSeq: frame.pushSeq },
        )
        return { packets, shared }
    }
    // The same steps as an ordinary login, on a private copy and with turns for
    // the other players in between. Resolves to nothing when the account shares
    // a team or changed meanwhile; the caller then logs in at one go.
    async stageEntry(session, entry, enter, placeReply, now, pause) {
        let deadline
        const turn = async (force) => {
            if (!force && performance.now() < deadline) return
            await pause()
            deadline = performance.now() + 3
        }
        // Resume in a turn of its own, with no commit under way.
        const idle = async () => {
            do {
                while (this.store.activeFlush) await this.store.activeFlush.catch(() => {})
                await turn(true)
            } while (this.store.activeFlush)
        }
        // A save left over from the last session would land in the middle and
        // look like a change by someone else.
        if (this.store.pending.has(session.id)) await this.store.flushDeferred().catch(() => {})
        await idle()
        const work = this.store.openEntry(session.id)
        if (!work || work.state.sharedTeamRun || work.state.multiCampaign) return
        const alone = () =>
            work.current() && !this.legacyMatchTeams.roomFor(session.id) && !this.teamV2.roomFor(session.id)
        const steps = enter(work.state, { staged: true }),
            advance = () => withGmBattleSession(this.tables, session, () => steps.next())
        let step
        do {
            await turn()
            try {
                if (!alone()) return
                step = advance()
            } catch (error) {
                // The ordinary login decides whether this is a real failure.
                console.warn('[login] staged entry abandoned: ' + error.message)
                return
            }
        } while (!step.done)
        const { packets, shared, rest } = step.value
        for (const packet of [...packets, ...rest]) {
            await turn()
            prepareFrame(packet.payload)
        }
        await turn(true)
        work.prepare()
        await idle()
        // From here on nothing else may run: what other players can change is
        // read, the login is stored and the session starts receiving pushes.
        if (!alone()) return
        const reply = placeReply([...packets, ...shared(), ...rest]),
            output = this.syncOptimization ? prepareSyncPackets(this.protocol, session, reply, entry.name) : reply
        if (!work.commit(entry.id, () => this.legacyMatchTeams.onLogin(session.id))) return
        session.entered = true
        session.homeMealStart = now
        session.abyssRotationWatch = abyssRotationWatch(this.tables, now)
        session.shopRefreshAt = this.shops.catalog.refreshCalendar(now).next
        session.nextDayAt = this.activities.nextDayAt(now)
        session.calendarMaintenancePending = false
        recordEntryWork(this, session, now)
        return output
    }
    // Between other work, once the client has loaded its first scene.
    async prepareActors(session, pause) {
        try {
            let next = 0
            while (next !== undefined) {
                await pause()
                // Reading now would wait for the disk.
                if (this.store.activeFlush) {
                    await this.store.activeFlush
                    continue
                }
                next = this.store.read(session.id, (state) =>
                    prepareActorAttributes({ tables: this.tables, protocol: this.protocol, state }, next),
                )
            }
        } catch {
            // Whatever is missing is written when it is first sent.
        }
    }
}
