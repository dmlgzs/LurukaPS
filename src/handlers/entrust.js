import { publishMaterialCampaignClock, expireSoloCampaign } from '../material-campaign-clock.js'
import { retireScenePause } from '../world-campaign-clock.js'
import { beginCampaignBattle, finishCampaignBattle, campaignReceiptMillis } from '../solo-campaign-time.js'
import { requireCrisisOpening, crisisHistoryRow } from '../crisis-surprise.js'
import { settleJiyiExplore } from '../jiyi-pavillion.js'
import { clearMapObjects, worldView, hasWorldDraft } from '../world-object-draft.js'
import { pushSceneMode } from '../scene-mode.js'
import { publishCombatSceneSnapshot, sceneEnemyObject } from '../combat-scene-snapshots.js'
import { captureRepeatFormation } from '../repeat-formation.js'
import { beginSoloStats, dungeonDetailedStats } from '../solo-dungeon-stats.js'
import { campaignEnemySlots } from '../campaign-stage-plan.js'
import { combatEntityView } from '../combat-enemy-lifecycle.js'
import { publishPartialDungeonDeaths } from '../dungeon-enemy-visibility.js'
import { captureDungeonFavorEntry } from '../dungeon-favor-entry.js'
import { settleDungeonPetFavor } from '../dungeon-pet-favor.js'
import { dungeonFavorRewardContext } from '../hero-favor-rewards.js'
import { claimRepeatChest, claimRepeatFirstPass } from '../repeat-event-rewards.js'
import { repeatStarTrustedCount } from '../repeat-star-progress.js'
import { isNextRepeatLevel, repeatEntryPlan, repeatSnapshot, repeatTaskSnapshot } from '../repeat-event.js'
import { readDraftField } from '../dirty-rows.js'
import {
    prepareMaterialStory,
    beginMaterialStory,
    beginAutomaticCrisisStory,
    materialStoryStartPayload,
    materialStoryPending,
    replayMaterialStory,
} from '../multiple-material-story.js'
import { ErrorCode } from '../error-codes.js'
import { materialClearCatalogue } from '../material-clear-progress.js'
import { rewardSource } from '../reward-source.js'
import { displayRewards } from '../reward-display.js'
import { spendDoubleDrop } from '../activity-double-drop.js'
import { soloDungeonMember } from '../current-map-attributes.js'
import { soloDungeonHistory, commissionSeconds } from '../solo-dungeon-history.js'
import { teachingGroupCompleted } from '../teaching-completion.js'
import { grantStaminaChest, staminaChestExperience } from '../stamina-chest-experience.js'
import { materialDungeonSnapshot, materialDungeonUnlocked } from '../material-dungeons.js'
import { weeklyDungeonUnlocked, prepareWeeklyQuota, requireWeeklySystem } from '../weekly-dungeons.js'
import { claimWeeklyChest } from '../weekly-chest.js'
import { claimCrisisChest } from '../crisis-chest.js'
import { requireCrisisPolicy, crisisOverStarRewardSnapshot, markCrisisOverStarRewardSent } from '../crisis-dungeons.js'
import { ensure, syncPlayer } from './common.js'
import { syncBattle, syncDungeonEntryBattle, syncDungeonReturnBattle } from '../battle.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { spendCurrency, spend } from '../inventory.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { worldSync, mapCreator, WORLD_MAP_CMD_ENTER, publishDungeonMapQuit } from './world.js'
import { enterStoryCampaignScene, endStoryCampaignScene, exitStoryCampaign } from './story-campaign.js'
import { enterCultTrialScene, exitCultTrial, endCultTrialScene } from './cult-trial.js'
import { loadCultTrialScene } from '../cult-trial.js'
import { enterAbyssScene } from './abyss-challenge.js'
import { reportNpcArenaLoadFinish } from '../npc-kibo-battle.js'
import { restoreDungeonRestartHeroes, restoreWipedDungeonHeroes } from '../actor-revival.js'
import { leaveSoloDungeonParty, snapshotDungeonParty, restoreDungeonParty } from '../dungeon-party-return.js'
import {
    requireChestMultiplier,
    requireChestTime,
    requireChestClaim,
    requireEquipmentSpace,
    previewsEquipment,
    recordChestClaim,
    finishChestPause,
    unclaimedChestExpired,
} from '../stamina-chest-rules.js'
import {
    getEntrustCatalog,
    entrustInfoSnapshot,
    entrustVictoryComplete,
    ensureEntrustSceneObjects,
    loadedSoloChestStage,
    refreshPersonalChest,
    normalizeEntrustInstanceState,
    entrustMultiSnapshot,
    currentEntrustMultiSnapshot,
    entrustMultiBaseSnapshot,
    entrustChestSnapshot,
    firstEntrustChestFree,
    entrustInstanceSnapshot,
    autoBattleInstance,
    entrustChestGivenUp,
    entrustDamageSnapshot,
    entrustCorpseSnapshot,
    campaignSnapshot,
} from '../entrust.js'

function isSingleEntrust(c) {
    return getEntrustCatalog(c.tables).get(c.state.entrust.run.entrust_id, c.state.entrust.run.kind).city.type === 2
}

function unlocked(rule, state) {
    if (!rule) return true
    return String(rule)
        .split('|')
        .every((part) => {
            const [kind, id, stars, ...extra] = part.split('#').map(Number)
            if (extra.length) return false
            if (kind === 2004) return state.player.basic_info.lv >= id
            if (kind === 2007) return (state.taskRecords ?? []).some((task) => task.task_id === id && task.count > 0)
            if (kind === 13044) return (state.entrust?.records?.[id]?.entrust_star ?? 0) >= stars
            return false
        })
}

// The solo type-12 client reads the count before handling the paid reward.
// One opening may consume several shares. Never replay the first-open event.
function notifySoloChestOpening(c, wasClaimed) {
    if (c.state.sharedTeamRun || wasClaimed || !c.state.entrust.run.chest_claimed) return
    c.pushBefore('SCProtoMultiCampaignFinishInfoSync', { reward_claimed_num: 1 })
    c.pushBefore('SCProtoMultiCampaignRewardClaimedNtf', { player_id: c.id })
}

function syncClaimedChest(c, loadedChest, repeatHeroes) {
    const run = c.state.entrust.run
    // The dispatcher already sends the final bag, balance and level changes.
    // Add the verified entry roster to that same 5008 for ordinary drops.
    if (!loadedChest || !run.rewards.every((r) => [3, 9, 10, 15].includes(r.itemtype)))
        syncPlayer({ ...c, push: c.pushBefore })
    else if (run.kind !== 'crisis')
        c.chestHeroIds = new Set(repeatHeroes ?? run.favor_entry.members.filter((m) => m.owned).map((m) => m.hero_guid))
    syncClosedChest(c, loadedChest)
}

export function syncClosedChest(c, loadedChest, expired = false) {
    if (!loadedChest) return syncEntrustStage(c)
    refreshPersonalChest(c.tables, c.state, loadedChest, expired)
    c.push('CSProtoStaminaBoxSync', entrustChestSnapshot(c.tables, c.state, c.now))
    // 9133 already publishes the completed object in its own 9103 batch.
    if (c.interactionChestId === loadedChest.row.id) return
    // The single scene has a real last-stage object; crisis chests also
    // remain present after finish_time becomes zero. Never replay enemy groups.
    const run = c.state.entrust.run
    if (run.kind === 'crisis' || isSingleEntrust(c)) {
        const creator_id = mapCreator(c),
            map_id = run.map_id
        const update = {
            cmd: 47,
            creator_id,
            map_id,
            map_info: {
                creator_id,
                map_id,
                objs: run.scene_objects.filter((obj) => obj.obj_id === loadedChest.row.id),
            },
        }
        if (c.pushWorldObjects) c.pushWorldObjects(update)
        else c.push('CSProtoWorldMapSync', update)
    }
}

function rollChestShares(drops, drop, times, randomInt, budget) {
    const merged = new Map()
    for (let i = 0; i < times; i++) {
        ensure(i < 4096, 'Drop roll limit', ErrorCode.GameConfig)
        for (const reward of drops.drops(drop, randomInt, budget)) {
            const key = `${reward.itemtype}:${reward.itemid}`
            const old = merged.get(key)
            if (old) old.itemnum += reward.itemnum
            else merged.set(key, { ...reward })
        }
    }
    return [...merged.values()]
}
function claimEntrustChest(c, times = 1, loadedChest) {
    c.extraChestRewards = undefined
    const run = c.state.entrust?.run
    if (run?.kind === 'crisis') {
        const wasClaimed = run.chest_claimed
        const rewards = claimCrisisChest(c, {
            box_id: getEntrustCatalog(c.tables).chest(run.entrust_id, 'crisis').id,
            times,
        })
        if (wasClaimed && loadedChest) return rewards
        notifySoloChestOpening(c, wasClaimed)
        if (!loadedChest)
            run.stage_index = getEntrustCatalog(c.tables).stages(run.entrust_id, 'crisis').at(-1).index + 1
        syncClaimedChest(c, loadedChest)
        return rewards
    }
    // Weekly rewards are introduced by the independent 9974 continuation.
    ensure(run?.kind !== 'weekly', 'Weekly chest claim is not implemented', ErrorCode.FunctionClosed)
    if (run?.kind === 'repeat') {
        const wasClaimed = run.chest_claimed
        const result = claimRepeatChest(c, times)
        if (wasClaimed) return result.rewards
        c.extraChestRewards = result.extra
        syncClaimedChest(c, loadedChest, result.heroGuids)
        return result.rewards
    }
    ensure(run?.battle_complete, 'Entrust battle is not finished', ErrorCode.StaminaBoxNotExist)
    ensure(run.map_id === c.state.world.map_id, 'Not in stamina chest map', ErrorCode.NotInMap)
    ensure(!entrustChestGivenUp(c.tables, run), 'Stamina chest was given up', ErrorCode.StaminaBoxNotExist)
    const catalog = getEntrustCatalog(c.tables),
        chest = catalog.chest(run.entrust_id, run.kind)
    requireChestMultiplier(c.tables, chest, times)
    if (run.chest_claimed) return []
    requireChestClaim(c, run, chest)
    // Fixed recipients come only from the genuinely captured entry, even when
    // type12 players change their current formation before claiming.
    const personalFavor = dungeonFavorRewardContext(c.tables, c.state, 'dungeon-chest')
    const free = firstEntrustChestFree(c.state, run, chest)
    // Native first-clear UI hides the multiplier settings. Do not interpret
    // a forged multi-share request as multiple free first rewards.
    ensure(!free || times === 1, 'First-free commission chest requires one share', ErrorCode.StaminaBoxTimesInvalid)
    const quotedCosts = parseRewards(chest.need).map((cost) => ({ ...cost, itemnum: cost.itemnum * times }))
    for (const cost of quotedCosts)
        ensure(Number.isSafeInteger(cost.itemnum) && cost.itemnum <= 0xffffffff, 'Invalid chest cost')
    const experience = staminaChestExperience(
        c.tables,
        catalog.get(run.entrust_id, run.kind).entrust.rewardShow,
        quotedCosts,
        times,
    )
    const costs = free ? [] : quotedCosts
    const mutationSource = costs.length
        ? c.mutationSourceRuntime?.prepare(c, {
              kind: run.kind === 'material' ? 'material' : 'entrust',
              run,
              box_id: chest.id,
              times,
              costs,
          })
        : undefined
    for (const [index, cost] of costs.entries()) {
        if (cost.itemtype === 10) spendCurrency(c.state, cost.itemid, cost.itemnum)
        else {
            ensure(cost.itemtype === 3, 'Unsupported chest cost', ErrorCode.GameConfig)
            spend(c.state, new Map([[cost.itemid, cost.itemnum]]), 0, c.now)
        }
        if (cost.itemnum > 0) c.mutationSourceRuntime?.paid(c, mutationSource, index, cost)
    }
    // Roll independently for each requested share, with the normal shared drop
    // budget. Costs, rewards and receipt commit atomically in dispatch.
    const drops = new WorldObjectCatalog(c.tables),
        budget = { count: 0 },
        rewards = rollChestShares(drops, chest.drop, times, c.randomInt, budget)
    run.rewards = grantStaminaChest(c, rewards, quotedCosts, personalFavor, experience)
    const bonus = spendDoubleDrop(c, run, costs, times)
    if (bonus) {
        const extra = rollChestShares(drops, chest.dropUp || chest.drop, bonus, c.randomInt, budget)
        ensure(
            !extra.some((r) => r.itemtype === 10 && [10, 11].includes(r.itemid)),
            'Unexpected bonus chest experience',
            ErrorCode.GameConfig,
        )
        c.extraChestRewards = grantRewards(c.tables, c.state, extra, 0, { personalFavor })
    }
    recordChestClaim(c, run, times)
    run.stage_index = catalog.stages(run.entrust_id, run.kind).at(-1).index + 1
    if (run.kind === 'material') notifySoloChestOpening(c, false)
    else {
        c.state.entrust.records[run.entrust_id].first_reward_claimed = true
        c.pushBefore('CSProtoInstanceInfoSync', entrustInstanceSnapshot(c.tables, c.state, run.entrust_id))
    }
    c.mutationSourceRuntime?.complete(c, mutationSource)
    syncClaimedChest(c, loadedChest)
    return run.rewards
}

function stageContext(c) {
    if (!readDraftField(c.state, 'entrust')?.run) return null
    const run = c.state.entrust?.run
    if (!run || c.state.world.map_id !== run.map_id) return null
    const catalog = getEntrustCatalog(c.tables)
    return { run, catalog, stages: catalog.stages(run.entrust_id, run.kind) }
}

function multiRecord(state, run) {
    const id = run.entrust_id
    if (run.kind === 'material') {
        const record = state.materialDungeonRecords?.[id]
        return record?.success_count ? record : null
    }
    if (run.kind === 'weekly') return state.weeklyDungeonRecords?.[id]
    if (run.kind === 'crisis') return state.crisisDungeons?.records?.[id]
    return null
}

// ManagedBattleManger.CheckStarRequirement reads three different stores.
// An unversioned repeat result does not prove a first unlock.
function autoBattleReady(state) {
    const run = state.entrust.run
    if (run.kind === 'repeat') {
        const data = run.repeat_event
        if (data?.mode !== 1) return null
        const mode = state.repeatEvent?.levels?.[data.activity + ':' + data.level]?.mode_save_data?.find(
            (row) => row.mode === data.mode,
        )
        if (!mode) return false
        const count = repeatStarTrustedCount(mode)
        return count === null ? null : count === 3
    }
    if ((run.kind ?? 'entrust') === 'entrust') return state.entrust.records?.[run.entrust_id]?.entrust_star === 3
    const record = multiRecord(state, run)
    return (record?.material_star ?? record?.star ?? record?.achieved_mask) === 7
}

export function syncEntrustStage(
    c,
    previousEnemyObjectId,
    {
        freshMaterialVictory = false,
        freshMainVictory = false,
        freshRepeatVictory = false,
        freshActiveDungeonVictory = false,
    } = {},
) {
    const repeatActivityBefore = freshRepeatVictory && readDraftField(c.state, 'repeatActivityClearProgress')
    const oldSeconds = freshMainVictory && commissionSeconds(c.state.entrust.records?.[c.state.entrust.run.entrust_id])
    const checkUnlock =
        (freshMaterialVictory || freshMainVictory || freshRepeatVictory || freshActiveDungeonVictory) &&
        !c.state.sharedTeamRun &&
        !c.state.entrust.run.battle_complete &&
        autoBattleReady(c.state) === false
    ensureEntrustSceneObjects(c.tables, c.state, c.now, {
        activationMs: campaignReceiptMillis(c),
        freshMaterialVictory,
        freshMainVictory,
        freshRepeatVictory,
        repeatDay: freshRepeatVictory ? c.activityCatalog.day(c.now) : undefined,
        freshActiveDungeonVictory,
    })
    if (freshRepeatVictory && repeatActivityBefore !== readDraftField(c.state, 'repeatActivityClearProgress')) {
        c.pushBefore('CSProtoRepeatEventTaskModify', repeatTaskSnapshot(c.tables, c.state, c.activityCatalog, c.now))
        c.activityCatalog?.notify(c)
    }
    // The interaction reply completes the marker/chest locally. Publish the
    // next wave only after that reply so the client cannot apply the old
    // marker state after the new world-object snapshot.
    // CancelReward can open the settlement page locally without a chest
    // request. Populate its first-pass reward store before the victory sync.
    const output = { ...c, pushBefore: c.push }
    if (freshRepeatVictory && !c.state.sharedTeamRun) claimRepeatFirstPass(output)
    const run = c.state.entrust.run
    const unlocked = checkUnlock && run.battle_complete && autoBattleReady(c.state) === true
    const timeChanged = freshMainVictory && oldSeconds !== commissionSeconds(c.state.entrust.records?.[run.entrust_id])
    syncEntrust(output, run, false, unlocked, timeChanged)
    if (c.state.sharedTeamRun) {
        c.sharedTeamRuns.publishPersonalScene(c)
        return
    }
    // The 9103 publisher adds the current mode before vitals and appearances.
    // Loading without a map update still sends its own mode below.
    const creator = mapCreator(c)
    syncEntrustEnemyBattle(c, previousEnemyObjectId, () =>
        c.push('CSProtoWorldMapSync', {
            cmd: 47,
            creator_id: creator,
            map_id: c.state.world.map_id,
            map_info: {
                creator_id: creator,
                map_id: c.state.world.map_id,
                objs: entrustCorpseSnapshot(c.state, c.state.entrust.run.scene_objects),
            },
        }),
    )
}

export function syncEntrustEnemyBattle(c, previousEnemyObjectId, publishObjects = () => {}) {
    const run = c.state.entrust?.run
    if (!run || run.status === 4 || run.map_id !== c.state.world.map_id || c.state.combat?.map_id !== run.map_id) return
    ensure(!c.state.sharedTeamRun, 'Shared NPC control requires its canonical adapter', ErrorCode.FunctionClosed)
    const single = isSingleEntrust(c)
    const records = worldView(c.state)
    const infos = [],
        livingGroups = new Map(),
        retired = []
    const releasePrevious = !single && previousEnemyObjectId && !run.corpse_cleanup?.[previousEnemyObjectId]
    for (const enemy of Object.values(c.state.combat.entities ?? {})) {
        const id = enemy.object_id
        if (releasePrevious && id === previousEnemyObjectId) retired.push(enemy.uuid)
        if (!records?.[`${run.map_id}:${id}`]?.active) continue
        infos.push({
            uuid: enemy.uuid,
            hp: enemy.hp,
            sp: enemy.sp ?? 0,
            alive_state: enemy.alive_state ?? (enemy.hp > 0 ? 0 : 1),
            reason: 1,
        })
        if (!single && enemy.hp > 0) {
            let group = livingGroups.get(id)
            if (!group) livingGroups.set(id, (group = []))
            group.push(enemy)
        }
    }
    publishCombatSceneSnapshot(c, infos, () => {
        publishObjects()
        // A whole group leaves together, after its corpse window if configured.
        for (const agent_uid of retired) {
            c.push('SCProtoControlChangeByDelNtf', { agent_uid })
            c.push('SCProtoObjDisappearNtf', { agent_uid })
        }
        for (const [objectId, living] of livingGroups) {
            // Current GetObjIndex derives each display slot from unit_id.
            // Packs, levels and vitals already use the existing scene snapshot.
            for (const enemy of living)
                c.push('SCProtoObjAppearNtf', {
                    map_id: run.map_id,
                    agent_uid: enemy.uuid,
                    agent_type: 4,
                    obj: sceneEnemyObject(objectId, { unit_id: enemy.uuid }),
                    lv: enemy.level,
                })
            // The intro needs a real loaded target, not an inactive story-temp group.
            // Give the client battle ownership only after the real END callback.
            // One grant refreshes every unit's AI/control state in this group.
            if (!(materialStoryPending(run) && objectId === run.materialStory.boss_id))
                c.push('SCProtoControlChangeByAddNtf', {
                    agent_uid: living[0].uuid,
                    cli_data: { uuid: living[0].uuid },
                })
        }
        if (!single && run.battle_complete && !run.chest_claimed && !entrustChestGivenUp(c.tables, run)) {
            const chest = getEntrustCatalog(c.tables).chest(run.entrust_id, run.kind)
            if (unclaimedChestExpired(run, chest, c.now)) return
            c.push('SCProtoObjAppearNtf', {
                map_id: run.map_id,
                agent_uid: ((8n << 56n) | BigInt(chest.worldmapid)).toString(),
                agent_type: 9,
                obj: { obj_id: chest.worldmapid, obj_type: 0 },
            })
        }
    })
}

export function entrustCorpsesDue(state, nowMs) {
    const run = state.entrust?.run
    return (
        !!run &&
        !!run.corpse_cleanup &&
        run.campaign_pause_at_ms === undefined &&
        !state.sharedTeamRun &&
        run.map_id === state.world.map_id &&
        Object.values(run.corpse_cleanup ?? {}).some((corpse) => corpse.at_ms <= nowMs)
    )
}

export function flushEntrustCorpses(c) {
    const nowMs = c.arena_now_ms ?? c.now * 1000
    if (!entrustCorpsesDue(c.state, nowMs)) return
    const run = c.state.entrust.run,
        due = Object.entries(run.corpse_cleanup).filter(([, corpse]) => corpse.at_ms <= nowMs),
        pending = { ...run.corpse_cleanup }
    for (const [id] of due) delete pending[id]
    run.corpse_cleanup = pending
    const creator = mapCreator(c)
    c.push('CSProtoWorldMapSync', {
        cmd: 48,
        creator_id: creator,
        map_id: run.map_id,
        map_info: {
            creator_id: creator,
            map_id: run.map_id,
            objs: run.scene_objects.filter((object) => due.some(([id]) => Number(id) === object.obj_id)),
        },
    })
    for (const [, corpse] of due)
        for (const agent_uid of corpse.ids) {
            c.push('SCProtoControlChangeByDelNtf', { agent_uid })
            c.push('SCProtoObjDisappearNtf', { agent_uid })
        }
}

export function validateEntrustObjectInteraction(c, objectId, completing) {
    if (!completing) return
    const context = stageContext(c)
    if (!context) return
    const stage = context.stages.find((entry) => entry.row.id === objectId)
    if (!stage) return
    if (c.state.sharedTeamRun) return c.sharedTeamRuns.validateStageInteraction(c, objectId)
    ensure(stage.index <= context.run.stage_index, 'Entrust stage is not active')
    if (
        (stage.type === 50 || (context.run.kind === 'crisis' && [51, 53].includes(stage.type))) &&
        stage.index === context.run.stage_index
    )
        ensure(
            context.catalog
                .victoryObjects(context.run.entrust_id, context.run.kind)
                .find((entry) => entry.objectId === objectId)?.count > 0 &&
                Object.values(c.state.combat?.entities ?? {}).filter(
                    (enemy) => enemy.object_id === objectId && enemy.hp === 0,
                ).length ===
                    String(c.tables.find('world_enemy_group', stage.row.expandId)?.enemyList ?? '')
                        .split('|')
                        .filter(Boolean).length,
            'Entrust enemy group is still alive',
        )
}

export function completeEntrustObject(c, objectId, completing) {
    if (!completing) return []
    const context = stageContext(c)
    if (!context) return []
    const { run, stages } = context
    const position = stages.findIndex((entry) => entry.row.id === objectId)
    if (position < 0) return []
    if (c.state.sharedTeamRun) {
        if (stages[position].type === 30) {
            c.sharedTeamRuns.requirePersonalVictory(c)
            return claimEntrustChest(c)
        }
        c.sharedTeamRuns.completeStageMarker(c, objectId)
        return []
    }
    if (stages[position].index !== run.stage_index) return []
    const stage = stages[position]
    if (stage.type === 13) {
        if (prepareMaterialStory(c)) {
            // The weekly marker is its own actual 9133 SetComplete trigger.
            // The following beginMaterialStoryInteraction publishes the intro.
            if (!['weekly', 'crisis'].includes(run.kind)) syncEntrustStage(c)
            return []
        }
        run.stage_index = stages[position + 1].index
        beginCampaignBattle(c, run)
        syncEntrustStage(c)
        return []
    }
    if (stage.type !== 30) return []
    ensure(
        position === stages.length - 1 && entrustVictoryComplete(context.catalog, c.state, run.entrust_id),
        'Entrust battle is not finished',
    )
    c.interactionChestId = objectId
    const rewards = claimEntrustChest(c, 1, loadedSoloChestStage(c.tables, c.state))
    return [...rewards, ...(c.extraChestRewards ?? [])]
}

export function advanceEntrustCombat(c, deadGroups, ownedDeaths) {
    // Loading/recovery has its own scene builder. An ordinary hit cannot
    // have completed a wave unless this report actually killed a member.
    if (!deadGroups?.size) return false
    const context = stageContext(c)
    if (!context || context.run.status !== 2 || materialStoryPending(context.run)) return false
    const { run, stages } = context
    const position = stages.findIndex((entry) => entry.index === run.stage_index)
    const stage = stages[position]
    if (!stage || (stage.type !== 50 && !(run.kind === 'crisis' && [51, 53].includes(stage.type)))) return false
    if (ownedDeaths && [undefined, 'entrust', 'material', 'weekly'].includes(run.kind))
        settleDungeonPetFavor(c, ownedDeaths, [stage.row.id])
    const slots = campaignEnemySlots(c.tables, stage.row)
    if (!slots.some(({ uuid }) => deadGroups.has(uuid))) return false
    const enemies = []
    for (const { uuid, pack } of slots) {
        const enemy = combatEntityView(c.state.combat, uuid)
        if (enemy?.hp !== 0 || enemy.alive_state !== 1 || enemy.pack_id !== pack || enemy.captured) {
            if (!c.state.sharedTeamRun) {
                const scene = publishPartialDungeonDeaths(c, run, [stage.row.id], deadGroups)
                if (scene) run.scene_objects = scene
            }
            return false
        }
        enemies.push(enemy)
    }
    if (!isSingleEntrust(c)) {
        const dying = enemies.filter((enemy) => deadGroups.has(enemy.uuid))
        const duration = Math.max(
            ...enemies.map((enemy) => {
                const config = c.tables.find('enemy', enemy.config_id),
                    unit = config && c.tables.find('unit', config.unitId)
                ensure(
                    unit &&
                        Number.isFinite(unit.corpseTime) &&
                        unit.corpseTime >= 0 &&
                        Number.isSafeInteger(Math.ceil(unit.corpseTime * 1000)),
                    'Entrust corpse lifetime configuration unavailable',
                    ErrorCode.GameConfig,
                )
                return Math.ceil(unit.corpseTime * 1000)
            }),
        )
        run.corpse_cleanup = {
            ...run.corpse_cleanup,
            [stage.row.id]: {
                at_ms: (c.arena_now_ms ?? c.now * 1000) + duration,
                ids: enemies.map((enemy) => enemy.uuid),
                indexes: dying.map((enemy) => enemy.slot),
            },
        }
    }
    // Battle reports share untouched world records. Fork these ten-ish scene
    // objects only when a wave ends, not on each high-frequency hit.
    if (!hasWorldDraft(c.state)) {
        c.state.worldObjects = { ...c.state.worldObjects }
        for (const object of run.scene_objects ?? []) {
            const key = `${run.map_id}:${object.obj_id}`
            const value = c.state.worldObjects[key]
            if (value) c.state.worldObjects[key] = { ...value, state_data: { ...value.state_data } }
        }
    }
    run.stage_index = stages[position + 1].index
    if ([30, 33].includes(stages[position + 1].type)) finishCampaignBattle(c, run)
    const chest = stages[position + 1].type === 30
    const freshMaterialVictory = chest && run.kind === 'material'
    const freshMainVictory = chest && (run.kind ?? 'entrust') === 'entrust'
    const freshRepeatVictory = chest && run.kind === 'repeat'
    const freshActiveDungeonVictory =
        (chest || stages[position + 1].type === 33) && ['weekly', 'crisis'].includes(run.kind)
    // Only the authoritative death path can cross the no-marker boundary.
    // Prepare before publishing so the boss is preloaded without combat control.
    const automaticStory = beginAutomaticCrisisStory(c, stage.index)
    syncEntrustStage(c, stage.row.id, {
        freshMaterialVictory,
        freshMainVictory,
        freshRepeatVictory,
        freshActiveDungeonVictory,
    })
    if (automaticStory) {
        worldSync(c, {}, 19, false)
        c.push('SCProtoPlayerStoryStart', materialStoryStartPayload(run.materialStory))
    }
    return true
}

function pushStarRewards(c, stars) {
    const data = stars.map((row) => ({
        ...row,
        rewards: { ...row.rewards, rewards: displayRewards(c.tables, row.rewards.rewards) },
    }))
    c.pushBefore('CSProtoEntrustOverStarRewardSync', { data })
}

function syncVictoryChest(c, run) {
    if (run.kind === 'jiyi') return
    if (run.kind === 'material') c.pushBefore('SCProtoDungeonMaterialInfoSync', materialDungeonSnapshot(c.state))
    else if (run.kind === 'repeat')
        c.pushBefore('CSProtoRepeatEventSync', repeatSnapshot(c.state, c.activityCatalog, c.now))
    else if (!['weekly', 'crisis'].includes(run.kind))
        c.pushBefore('CSProtoEntrustInfoSync', entrustInfoSnapshot(c.state))
    c.pushBefore('CSProtoStaminaBoxSync', entrustChestSnapshot(c.tables, c.state, c.now))
}

export function syncEntrust(c, run, entering = false, unlocked = false, timeChanged = false) {
    ensure(
        !(c.state.sharedTeamRun && run.map_id === c.state.world.map_id) || c.sharedTeamRuns,
        'Shared dungeon snapshot authority is unavailable',
        ErrorCode.GameConfig,
    )
    // 9004 queues a one-shot notification consumed when the settlement opens.
    if (unlocked) c.pushBefore('CSProtoAutoFKSync', { u32s: [run.dungeon_id] })
    const stars = run.over_star_rewards
    if (stars?.length) pushStarRewards(c, stars)
    if (run.kind === 'crisis') {
        const rewards = crisisOverStarRewardSnapshot(c.state, run)
        if (rewards) {
            // Populate the distinct settlement reward cache before status4
            // makes MultipleSettlementComponent open its result page.
            pushStarRewards(c, rewards.data)
            markCrisisOverStarRewardSent(c.state, run)
        }
    }
    const participants =
            c.state.sharedTeamRun && run.map_id === c.state.world.map_id
                ? c.sharedTeamRuns.requireCurrent(c).run.members.length
                : 1,
        multi =
            c.state.sharedTeamRun && run.map_id === c.state.world.map_id
                ? c.sharedTeamRuns.multiSnapshot(c, run)
                : entrustMultiSnapshot(run, participants)
    const active = [2, 3, 4].includes(run.status) && run.map_id === c.state.world.map_id
    const soloResult = run.battle_complete && soloDungeonMember(c.state)
    if (active) publishMaterialCampaignClock(c)
    if (isSingleEntrust(c)) {
        if ((unlocked || stars?.length || timeChanged) && run.kind !== 'repeat')
            c.pushBefore('CSProtoInstanceInfoSync', entrustInstanceSnapshot(c.tables, c.state, run.entrust_id))
        c.pushBefore('CSProtoCampaignInfoSync', campaignSnapshot(run))
    } else {
        if (active) {
            const base = entrustMultiBaseSnapshot(c.tables, c.state, c.id, {
                sharedRuns: c.sharedTeamRuns,
                combatSessionId: c.combatSessionId,
                states: c.sharedTeamStates,
            })
            const soloEntry = entering && soloDungeonMember(c.state)
            if (soloEntry) c.pushBefore('CSProtoMultiCampaignPlayerStatusSync', base.player_status_list[0])
            c.pushBefore('CSProtoMultiCampaignBaseInfoSync', base)
            if (soloEntry) c.pushBefore('CSProtoMultiCampaignMemberAttrSync', base.player_attr_list[0])
        }
        const record = multiRecord(c.state, run)
        const history = c.state.sharedTeamRun
            ? { ...multi, star: record?.material_star ?? record?.achieved_mask ?? record?.star ?? multi.star }
            : run.kind === 'crisis'
              ? crisisHistoryRow(c.state, run.dungeon_id, run.entrust_id, run.map_id, record, run.enable_end_time)
              : soloDungeonHistory(run.dungeon_id, run.entrust_id, run.map_id, record, run.enable_end_time)
        if (history) c.pushBefore('CSProtoMultiCampaignInfoSync', { camp: [history] })
        if (unlocked) c.pushBefore('CSProtoInstanceInfoSync', { infos: [autoBattleInstance(run.dungeon_id)] })
        // 9513 refreshes the chest cache and dispatches the win immediately.
        // A departing solo run must not repopulate that cache after exit.
        if (soloResult && active) syncVictoryChest(c, run)
        c.pushBefore(
            'CSProtoCurMultiCampaignInfoSync',
            currentEntrustMultiSnapshot(
                run,
                active
                    ? multi
                    : { ...multi, status: 1, ...(!c.state.sharedTeamRun ? { map_id: 0, line_id: 0, star: 0 } : {}) },
            ),
        )
    }
    if (stars) delete run.over_star_rewards
    c.pushBefore(
        'SCProtoMultiCampaignPlayerDmgInfoSync',
        c.state.sharedTeamRun && run.map_id === c.state.world.map_id
            ? c.sharedTeamRuns.damageSnapshot(c)
            : entrustDamageSnapshot(c.state, c.id),
    )
    // 9505 exit clears the client's chest cache. Do not immediately
    // repopulate it with the previous map's unclaimed box.
    if (run.battle_complete && !soloResult && (active || c.state.sharedTeamRun)) syncVictoryChest(c, run)
    if (c.state.sharedTeamRun && run.map_id === c.state.world.map_id)
        for (const option of c.sharedTeamRuns.settlementSnapshots(c))
            c.pushBefore('CSProtoMultiCampaignSetTeamOptionSync', option)
    settleJiyiExplore(c, run)
}

export function exitEntrust(c, { multiQuit = false } = {}) {
    const entrust = c.state.entrust,
        run = entrust?.run
    ensure(run, 'No active entrust', ErrorCode.EntrustNotInEntrust)
    const solo = soloDungeonMember(c.state)
    if (solo) c.pushBefore('CSProtoMultiCampaignPlayerStatusSync', { player_id: c.id, status: 3 })
    if (solo && multiQuit) {
        // The 9511 callback clears the challenge selection. Only the player
        // departure (9605) precedes it. Release the old map before 9513.
        publishDungeonMapQuit(c)
        c = { ...c, pushBefore: c.push }
    }
    restoreWipedDungeonHeroes(c, run)
    claimRepeatFirstPass(c)
    const single = isSingleEntrust(c)
    run.status = !single && run.status === 3 ? 5 : 1
    // Quitting an unfinished challenge is not a timed settlement.
    if (!solo) run.end_time ??= c.now
    syncEntrust(c, run)
    // 9503 releases the map after 9505 and before publishing departure
    // vitals. 9511 already released it above, after its empty reply.
    const returning = { ...c, push: c.pushBefore }
    if (single) publishDungeonMapQuit(returning)
    const restoreParty = single || (solo && multiQuit) ? leaveSoloDungeonParty(returning) : undefined
    // Older builds also started the unrelated single-player campaign manager.
    if (!single)
        c.pushBefore('CSProtoCampaignInfoSync', { status: 1, dungeon_id: run.dungeon_id, cur_scene_id: run.map_id })
    Object.assign(c.state.world, run.return_world)
    delete c.state.combat
    delete entrust.run
    const publishWorld = worldSync(returning, {}, WORLD_MAP_CMD_ENTER, true, {
        deferPublish: true,
        soloDungeonExit: !!solo,
    })
    restoreParty?.(returning)
    syncDungeonReturnBattle(returning, () => {
        publishWorld()
        if (c.state.sharedTeamRun)
            pushSceneMode(returning, { multiplayer: c.tables.find('world_city', c.state.world.map_id)?.type === 4 })
    })
    return {}
}

export function startEntrust(c, id, restart = false, kind = 'entrust', { deferPublish = false, repeatPlan } = {}) {
    const tables = c.tables,
        catalog = getEntrustCatalog(tables)
    const config = catalog.get(id, kind),
        active = c.state.entrust?.run
    ensure(
        (kind === 'material') === !!config.material &&
            (kind === 'repeat') === !!config.repeat &&
            (kind === 'weekly') === !!config.weekly &&
            (kind === 'crisis') === !!config.crisis,
        'Dungeon entry type does not match configuration',
    )
    if (kind === 'weekly') requireWeeklySystem(c)
    if (kind === 'crisis') requireCrisisPolicy()
    const enableEnd = kind === 'crisis' ? requireCrisisOpening(c, config) : undefined
    ensure(
        kind === 'weekly'
            ? weeklyDungeonUnlocked(config.entrust.taskUnlock, c.state)
            : kind === 'material'
              ? materialDungeonUnlocked(config.entrust.taskUnlock, c.state)
              : unlocked(config.entrust.taskUnlock, c.state),
        'Dungeon is locked',
        ErrorCode.EntrustUnlock,
    )
    ensure(!c.state.multiCampaign && !c.state.storyCampaign && !c.state.cultTrial, 'Another dungeon is active')
    // Current DungeonManager.ReqEnterEntrust sends9514 directly from a paid
    // victory settlement. No separate9503 precedes selecting the next entry.
    const settledSoloEntrust =
        kind === 'entrust' &&
        (active?.kind ?? 'entrust') === 'entrust' &&
        active?.map_id === c.state.world.map_id &&
        active.status === 3 &&
        active.battle_complete === true &&
        active.chest_claimed === true &&
        !c.state.sharedTeamRun
    const nextRepeat =
        kind === 'repeat' &&
        !restart &&
        active?.kind === 'repeat' &&
        !c.state.sharedTeamRun &&
        active.status === 3 &&
        active.battle_complete === true &&
        active.map_id === c.state.world.map_id &&
        isNextRepeatLevel(tables, active, repeatPlan) &&
        catalog.get(active.entrust_id, 'repeat').scene.id === active.map_id
    ensure(
        !active ||
            settledSoloEntrust ||
            nextRepeat ||
            (restart &&
                active.entrust_id === id &&
                (active.kind ?? 'entrust') === kind &&
                (kind === 'repeat' ? [1, 2, 3, 4] : [2, 3, 4]).includes(active.status)),
        'Another entrust is active',
        ErrorCode.InDungeon,
    )
    // 9508 and 10503 carry the same target on retry. Once admitted, do
    // not rebuild the fresh encounter while it is waiting at its marker.
    const directRetry = restart && !deferPublish && !c.state.sharedTeamRun && (kind === 'entrust' || kind === 'repeat')
    if (
        directRetry &&
        active?.restart_of !== undefined &&
        active.status === 2 &&
        !active.battle_start_time &&
        active.map_id === c.state.world.map_id &&
        active.map_id === config.scene.id &&
        active.dungeon_id === config.dungeon.id
    )
        return {}
    // Award only the previous level's earned first pass. Opening its stamina
    // chest is a separate choice and must not be implied by transferring.
    if (active && (settledSoloEntrust || nextRepeat || (directRetry && active.battle_complete)))
        restoreWipedDungeonHeroes(c, active)
    if (nextRepeat) claimRepeatFirstPass(c)
    if (
        !restart &&
        !deferPublish &&
        (config.material || config.weekly || config.crisis) &&
        checksEquipmentBag(c, config, false)
    )
        requireEquipmentSpace(c)
    if (kind === 'weekly') prepareWeeklyQuota(tables, c.state, c.now)
    // The old combat runtime owns pet life and SP. Snapshot only the
    // participating permanent pairs before creating the new encounter.
    const party = !deferPublish ? snapshotDungeonParty(c, false, { includeCooldowns: false }) : undefined
    const entrust = normalizeEntrustInstanceState(c.state)
    {
        const w = c.state.world
        // Enter/ReEnter always starts a new challenge. Only login/load
        // resumes an existing run; historical stars never restore a box.
        if (kind === 'entrust' && entrust.records[id]) delete entrust.records[id].pending_chest
        const run = {
            ...(kind !== 'entrust' ? { kind } : {}),
            ...(repeatPlan ? { repeat_event: repeatPlan } : {}),
            ...(directRetry && active ? { restart_of: active.instance_id ?? null } : {}),
            ...(enableEnd ? { enable_end_time: enableEnd } : {}),
            entrust_id: id,
            dungeon_id: config.dungeon.id,
            map_id: config.scene.id,
            instance_id: entrust.nextInstanceId++,
            status: 2,
            star: 0,
            hero_deaths: 0,
            damage_total: '0',
            boss_damage_total: '0',
            start_time: c.now,
            return_world: active?.return_world ?? {
                map_id: w.map_id,
                point_id: w.point_id,
                area_id: w.area_id,
                pos: { ...w.pos },
                angle: w.angle,
            },
        }
        entrust.run = run
        Object.assign(w, tables.position(config.point))
        delete c.state.combat
        clearMapObjects(c.state, run.map_id)
    }
    // Entrust sends the new clock before worldSync. A fresh run can reuse
    // the same map, so the previous map ID alone is not a restart signal.
    if (!c.state.sharedTeamRun && (!deferPublish || config.city.type === 2)) retireScenePause(c)
    ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
    const publishDungeon = () => {
        c.pushBefore('CSProtoCurMultiCampaignInfoSync', {
            status: 1,
            dungeon_id: entrust.run.dungeon_id,
            star: 0,
            reward_claimed_num: 0,
        })
        syncEntrust(c, entrust.run, true)
    }
    if (!deferPublish) publishDungeon()
    // Official9514 acknowledges admission before the transfer and per-actor
    // snapshots. Its response also releases NetMsgMaskPlugin even when the
    // caller has no business callback. Keep shared atomic publication intact.
    const entryOutput = deferPublish ? { ...c, push: c.pushBefore } : { ...c, push: c.push, pushBefore: c.push },
        publishScene = worldSync(entryOutput, {}, active ? 49 : 256, false, {
            deferPublish: true,
            preparedDungeonInfo: !deferPublish,
        })
    restoreDungeonParty(entryOutput, party, false)
    // Capture after worldSync restores an expired story/home trial formation.
    if (kind === 'repeat') entrust.run.repeat_formation = captureRepeatFormation(c.state, entrust.run, c.now)
    else if (kind !== 'jiyi') entrust.run.favor_entry = captureDungeonFavorEntry(tables, c.state, entrust.run, c.now)
    beginSoloStats(c.state, entrust.run)
    const publishBattle = () => {
        if (deferPublish) syncBattle(entryOutput)
        else syncDungeonEntryBattle(entryOutput, publishScene)
    }
    if (deferPublish) return { publishDungeon, publishScene, publishBattle }
    publishBattle()
    return {}
}

// ShouldCheckDungeonBagLimit uses the dungeon, not the chest or its multiplier.
// With older tables the reward kinds match all shared 1.1 flags. Preserve
// the original material-tab check for clients without grid synchronization.
function checksEquipmentBag(c, config, settlement) {
    const flag = config.dungeon.checkBagLimit
    if (flag !== undefined) return flag === 1
    if (settlement || c.worldGridActive) return previewsEquipment(config.entrust.rewardShow)
    return config.material && materialClearCatalogue(c.tables).rows.get(config.entrust.id)?.tag === 3
}

export function startMaterialDungeon(c, r) {
    ensure(
        r.scene_type === 12 && !r.dungeon_site && !r.stage_id,
        'Unsupported material dungeon entry parameters',
        ErrorCode.FunctionClosed,
    )
    const material = c.tables.get('dungeon_material').filter((row) => row.dungeonId === r.dungeon_id),
        weekly = c.tables.get('dungeon_weekly').filter((row) => row.dungeonId === r.dungeon_id),
        crisis = c.tables.get('dungeon_crisiscrusade').filter((row) => row.dungeonId === r.dungeon_id)
    ensure(
        material.length + weekly.length + crisis.length > 0,
        'Dungeon entry configuration unavailable',
        ErrorCode.DungeonConfNotExist,
    )
    ensure(
        material.length + weekly.length + crisis.length === 1,
        'Dungeon entry configuration is ambiguous',
        ErrorCode.GameConfig,
    )
    return startEntrust(
        c,
        (weekly[0] ?? material[0] ?? crisis[0]).id,
        false,
        weekly.length ? 'weekly' : material.length ? 'material' : 'crisis',
    )
}

export function restartMaterialDungeon(c) {
    if (c.state.sharedTeamRun) {
        ensure(c.sharedTeamRuns, 'Shared restart authority is unavailable', ErrorCode.GameConfig)
        return c.sharedTeamRuns.restartScene(c)
    }
    const run = c.state.entrust?.run
    ensure(
        run && ['material', 'weekly', 'crisis'].includes(run.kind),
        'No active material or weekly dungeon',
        ErrorCode.NotInMultiCampaign,
    )
    normalizeEntrustInstanceState(c.state)
    const positive = (value) => Number.isSafeInteger(value) && value > 0
    ensure(
        [run.entrust_id, run.dungeon_id, run.map_id, c.state.entrust.nextInstanceId].every(positive) &&
            (run.instance_id === undefined ||
                (positive(run.instance_id) && c.state.entrust.nextInstanceId > run.instance_id)) &&
            (run.restart_of === undefined || run.restart_of === null || positive(run.restart_of)),
        'Invalid saved dungeon restart identity',
        ErrorCode.GameConfig,
    )
    const definition = c.tables.find(
        run.kind === 'weekly' ? 'dungeon_weekly' : run.kind === 'crisis' ? 'dungeon_crisiscrusade' : 'dungeon_material',
        run.entrust_id,
    )
    ensure(definition, 'Dungeon restart configuration unavailable', ErrorCode.DungeonConfNotExist)
    const route = getEntrustCatalog(c.tables).get(run.entrust_id, run.kind)
    ensure(
        (run.kind === 'weekly' ? route.weekly : run.kind === 'crisis' ? route.crisis : route.material) &&
            definition.dungeonId === run.dungeon_id &&
            route.dungeon.id === run.dungeon_id &&
            route.scene.id === run.map_id,
        'Saved dungeon restart does not match its configured route',
        ErrorCode.GameConfig,
    )
    ensure(c.state.world.map_id === run.map_id, 'Dungeon restart scene is not active', ErrorCode.NotInDungeonMap)
    ensure([2, 3, 4].includes(run.status), 'Dungeon restart is no longer active', ErrorCode.DungeonNotIn)
    // A second click/retry while the freshly created encounter is still at
    // its initial marker must not allocate another instance or cut the map.
    if (run.restart_of !== undefined && run.status === 2 && !run.battle_start_time) return {}
    ensure(
        c.state.entrust.nextInstanceId < Number.MAX_SAFE_INTEGER,
        'Dungeon restart identity exhausted',
        ErrorCode.GameConfig,
    )
    // Keep an in-battle restart or replay of the admitted attempt independent.
    if (run.status !== 2 && checksEquipmentBag(c, route, true)) requireEquipmentSpace(c)
    const previous = run.instance_id ?? null
    restoreDungeonRestartHeroes(c)
    startEntrust(c, run.entrust_id, true, run.kind)
    c.state.entrust.run.restart_of = previous
    return {}
}

export function restartSingleEntrust(c) {
    const old = c.state.entrust?.run,
        kind = old?.kind ?? 'entrust'
    ensure(
        old &&
            !c.state.storyCampaign &&
            !c.state.sharedTeamRun &&
            !c.state.multiCampaign &&
            !c.state.cultTrial &&
            !c.state.abyssRun,
        'No independent single commission is active',
        ErrorCode.DungeonNotIn,
    )
    normalizeEntrustInstanceState(c.state)
    ensure(
        [old.entrust_id, old.dungeon_id, old.map_id].every(
            (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff,
        ),
        'Saved single commission identifiers are malformed',
        ErrorCode.GameConfig,
    )
    const route = getEntrustCatalog(c.tables).get(old.entrust_id, kind)
    ensure(route.city.type === 2, '9501 is not the multiplayer restart entry', ErrorCode.DungeonNotIn)
    ensure(
        c.state.world.map_id === old.map_id && route.scene.id === old.map_id && route.dungeon.id === old.dungeon_id,
        'Single commission restart scene changed',
        ErrorCode.NotInDungeonMap,
    )
    if (old.status === 2 && old.restart_pending_load) {
        const receipt = c.state.lastCampaignRestart
        ensure(
            receipt?.version === 1 &&
                receipt.kind === 'entrust' &&
                receipt.to_instance_id === old.instance_id &&
                receipt.from_instance_id === old.restart_of,
            'Single commission restart loading receipt is detached',
            ErrorCode.GameConfig,
        )
        return {}
    }
    ensure(old.status === 4, 'Single commission has no failed attempt to restart', ErrorCode.DungeonNotIn)
    const positive = (value) => Number.isSafeInteger(value) && value > 0,
        next = c.state.entrust.nextInstanceId ?? (old.instance_id === undefined ? 1 : old.instance_id + 1)
    ensure(
        (old.instance_id === undefined || positive(old.instance_id)) &&
            positive(next) &&
            next < Number.MAX_SAFE_INTEGER &&
            (old.instance_id === undefined || next > old.instance_id),
        'Single commission counter is damaged or exhausted',
        ErrorCode.GameConfig,
    )
    // The single-scene failure page sends 9501 with no route parameters.
    const repeatPlan = kind === 'repeat' ? repeatEntryPlan(c, old.repeat_event ?? {}) : undefined
    if (repeatPlan)
        ensure(
            repeatPlan.dungeonId === old.dungeon_id,
            'Repeat restart route changed',
            ErrorCode.RepeatEventLevelMapInvalid,
        )
    // A solo 9501 defers publication just like a shared entry, but owns
    // its own pet state and must carry it across the scene rebuild.
    const party = snapshotDungeonParty(c, false, { includeCooldowns: false })
    const prior = structuredClone(old)
    c.state.entrust.nextInstanceId = next
    const plan = startEntrust(c, old.entrust_id, true, kind, { deferPublish: true, repeatPlan }),
        fresh = c.state.entrust.run
    fresh.restart_of = old.instance_id ?? null
    fresh.restart_pending_load = true
    c.state.lastCampaignRestart = {
        version: 1,
        kind: 'entrust',
        from_instance_id: old.instance_id ?? null,
        to_instance_id: fresh.instance_id,
        prior,
    }
    restoreDungeonRestartHeroes(c)
    restoreDungeonParty(c, party, false)
    plan.publishDungeon()
    plan.publishScene()
    plan.publishBattle()
    return {}
}

export function registerEntrust(on, tables) {
    const catalog = getEntrustCatalog(tables)
    const sync = syncEntrust
    const start = (c, id, restart = false) => startEntrust(c, id, restart)

    on('MultiCampaignDetailedStats', dungeonDetailedStats)
    on('MultiCampaignSetTeamOptionReq', (c, r) => {
        const stay = r.stay ?? false
        ensure(typeof stay === 'boolean', 'Invalid settlement stay choice', ErrorCode.ReqParamsError)
        if (c.state.sharedTeamRun) {
            ensure(c.sharedTeamRuns, 'Shared settlement authority is unavailable', ErrorCode.GameConfig)
            return c.sharedTeamRuns.setSettlementOption(c, stay)
        }
        const run = c.state.entrust?.run
        if (!run) {
            const last = c.state.lastDungeonTeamOption
            ensure(
                !c.state.multiCampaign && last?.version === 1 && last.stay === stay,
                'No matching completed settlement option',
                ErrorCode.NotInMultiCampaign,
            )
            ensure(
                Number.isSafeInteger(last.instance_id) && last.instance_id > 0,
                'Saved settlement option instance is malformed',
                ErrorCode.GameConfig,
            )
            if (last.shared_run_id) {
                ensure(c.sharedTeamRuns, 'Shared settlement history authority is unavailable', ErrorCode.GameConfig)
                ensure(
                    c.sharedTeamRuns.repeatSceneExit(c) &&
                        c.state.lastSharedSceneExit.id === last.shared_run_id &&
                        c.state.lastSharedSceneExit.generation === last.generation &&
                        c.state.lastSharedSceneExit.entry_instance_id === last.instance_id,
                    'Settlement repeat has no matching scene departure',
                    ErrorCode.TeamWaitStateSync,
                )
            }
            return // No old unscoped9576 may overwrite a later team's cache.
        }
        ensure(
            run.map_id === c.state.world.map_id && [2, 3, 4].includes(run.status),
            'Settlement scene is not active',
            ErrorCode.NotInDungeonMap,
        )
        ensure(
            !stay || [3, 4].includes(run.status),
            'Stay selection requires a settlement',
            ErrorCode.TeamWaitStateSync,
        )
        c.state.lastDungeonTeamOption = { version: 1, instance_id: run.instance_id, stay }
        c.push('CSProtoMultiCampaignSetTeamOptionSync', { player_id: c.id, stay })
    })

    on('EnterEntrust', (c, r) => start(c, r.entrust_id))
    on('ReEnterEntrust', (c, r) => start(c, r.entrust_id, true))
    on('EnterDungeonScene', (c, r) => {
        if (c.state.abyssRun) return enterAbyssScene(c, r)
        if (c.state.cultTrial) return enterCultTrialScene(c, r)
        if (c.state.storyCampaign) return enterStoryCampaignScene(c, r)
        const run = c.state.entrust?.run
        if (c.state.sharedTeamRun) c.sharedTeamRuns.recoverPersonalVictory(c)
        ensure(
            run && [2, 3, 4].includes(run.status) && (!r.scene_id || r.scene_id === run.map_id),
            'Entrust scene is not active',
            ErrorCode.EntrustMapInvalid,
        )
        ensure(!r.creator_id || r.creator_id === mapCreator(c), 'Entrust creator mismatch')
        ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
        sync(c, run)
        worldSync({ ...c, push: c.pushBefore }, {}, 256, false)
        return {}
    })
    on('MultiCampaignPlayerLoadFinish', (c) => {
        if (c.state.sharedTeamRun && c.state.entrust?.run?.map_id === c.state.world.map_id) {
            ensure(c.sharedTeamRuns, 'Shared loading authority is unavailable', ErrorCode.GameConfig)
            c.sharedTeamRuns.requireScene(c)
            c.sharedTeamRuns.ensureEncounter(c, { states: c.sharedTeamStates })
            c.sharedTeamRuns.recoverPersonalVictory(c)
            const appearances = c.sharedTeamRuns.playerAppearances(c, { states: c.sharedTeamStates })
            c.sharedTeamRuns.noteProxyReport(c)
            c.state.entrust.run.loading_complete_at ??= c.now
            // Rebind after the scene/proxy change as well as at initial entry;
            // native GetTeamMemberCount reads PlayingData.dungeonPlayerNum.
            syncEntrust(c, c.state.entrust.run)
            pushSceneMode({ ...c, push: c.pushBefore }, { multiplayer: true })
            for (const appearance of appearances) c.pushBefore('SCProtoObjAppearNtf', appearance)
            c.pushBefore('CSProtoMultiCampaignPlayerLoadingPageCompleteNtf', { u32: c.id })
            // Do not run the private syncEntrustEnemyBattle path for every
            // participant. Replay only an already issued canonical grant.
            c.sharedTeamRuns.replayEncounterControl(c)
            c.sharedTeamRuns.replayPersonalChest(c)
            c.sharedTeamRuns.replaySummons(c)
            return
        }
        if (c.state.combat?.npcDuel && c.state.multiCampaign?.map_id === c.state.world.map_id) {
            reportNpcArenaLoadFinish(c)
            c.pushBefore('CSProtoMultiCampaignPlayerLoadingPageCompleteNtf', { u32: c.id })
            return
        }
        if (c.state.cultTrial) {
            c.pushBefore('CSProtoMultiCampaignPlayerLoadingPageCompleteNtf', { u32: c.id })
            loadCultTrialScene(c)
            return
        }
        const run = c.state.entrust?.run
        if (!run) {
            ensure(
                c.state.multiCampaign && c.state.world.map_id === c.state.multiCampaign.map_id,
                'No active dungeon loading',
            )
            c.pushBefore('CSProtoMultiCampaignPlayerLoadingPageCompleteNtf', { u32: c.id })
            return
        }
        ensure([2, 3, 4].includes(run.status) && c.state.world.map_id === run.map_id, 'No active entrust loading')
        expireSoloCampaign(tables, c.state, campaignReceiptMillis(c))
        ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
        run.loading_complete_at ??= c.now
        sync(c, run)
        c.pushBefore('CSProtoMultiCampaignPlayerLoadingPageCompleteNtf', { u32: c.id })
        // Keep the dungeon's AOI/preload mode and give this local client
        // ownership of the active group through the normal control protocol.
        pushSceneMode(c)
        syncEntrustEnemyBattle(c)
        replayMaterialStory(c)
    })
    on('EndDungeonScene', (c, r) => {
        if (c.state.cultTrial) return endCultTrialScene(c, r)
        if (c.state.storyCampaign) return endStoryCampaignScene(c, r)
        const entrust = c.state.entrust,
            run = entrust?.run
        ensure(run && [2, 3, 4].includes(run.status), 'No active entrust', ErrorCode.EntrustNotInEntrust)
        if (c.state.sharedTeamRun) {
            if (r.result === 4 && !run.battle_complete) {
                c.sharedTeamRuns.timeoutFailure(c, { required: true })
                return {}
            }
            ensure(
                r.result === 3 || run.battle_complete,
                'Shared failure settlement is not implemented',
                ErrorCode.FunctionClosed,
            )
            c.sharedTeamRuns.recoverPersonalVictory(c)
            c.sharedTeamRuns.requirePersonalVictory(c)
            return {}
        }
        if (run.status === 3) {
            claimRepeatFirstPass(c)
            return {}
        }
        if (expireSoloCampaign(tables, c.state, campaignReceiptMillis(c))) {
            sync(c, run)
            return {}
        }
        if (run.status === 4) {
            ensure(r.result === 4, 'Failed dungeon cannot accept a different settlement', ErrorCode.DungeonNotIn)
            return {}
        }
        ensure([1, 3, 4].includes(r.result), 'Invalid entrust result')
        if (r.result === 3) {
            ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
            ensure(entrustVictoryComplete(catalog, c.state, run.entrust_id), 'Entrust enemies are not defeated')
            // Combat unlocks the chest. Its 9133 interaction delivers the
            // reward and star; a 9507 victory report alone cannot claim it.
            ensure(stageContext(c).stages.at(-1).index === run.stage_index, 'Entrust chest is not ready')
        } else run.status = r.result
        finishCampaignBattle(c, run)
        sync(c, run)
        return {}
    })
    on('CampaignQuit', (c) => {
        if (c.state.sharedTeamRun) return c.sharedTeamRuns.exitScene(c, exitEntrust)
        if (
            !c.state.cultTrial &&
            !c.state.storyCampaign &&
            !c.state.entrust?.run &&
            c.sharedTeamRuns?.repeatSceneExit(c)
        )
            return {}
        return c.state.cultTrial
            ? exitCultTrial(c)
            : c.state.storyCampaign
              ? exitStoryCampaign(c, { ackBeforeReturn: true })
              : exitEntrust(c)
    })
    on('StaminaBoxGet', (c, r) => {
        const run = c.state.entrust?.run
        if (c.state.sharedTeamRun) {
            c.sharedTeamRuns.recoverPersonalVictory(c)
            c.sharedTeamRuns.requirePersonalVictory(c)
        }
        const loadedChest = loadedSoloChestStage(tables, c.state)
        let rewards
        if (run?.kind === 'weekly') {
            const wasClaimed = run.chest_claimed
            rewards = claimWeeklyChest(c, r)
            if (c.state.sharedTeamRun) c.pushBefore('SCProtoMultiCampaignFinishInfoSync', { reward_claimed_num: 1 })
            else notifySoloChestOpening(c, wasClaimed)
            if (!loadedChest || !wasClaimed) syncClaimedChest(c, loadedChest)
        } else {
            ensure(
                run && r.box_id === catalog.chest(run.entrust_id, run.kind).id,
                'Invalid entrust chest claim',
                ErrorCode.StaminaBoxNotExist,
            )
            ensure(run.map_id === c.state.world.map_id, 'Not in stamina chest map', ErrorCode.NotInMap)
            if (!loadedChest)
                ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
            rewards = claimEntrustChest(c, r.times, loadedChest)
        }
        const src = rewardSource(c.tables, 'staminaChest')
        const extra = c.extraChestRewards ?? []
        return {
            reward: { rewards: displayRewards(tables, rewards), src },
            extra_reward: { rewards: displayRewards(tables, extra), ...(extra.length ? { src } : {}) },
        }
    })
    on('StaminaBoxGiveUp', (c, r) => {
        if (c.state.sharedTeamRun) {
            c.sharedTeamRuns.recoverPersonalVictory(c)
            c.sharedTeamRuns.requirePersonalVictory(c)
        }
        ensure(
            Number.isInteger(r.box_id) && r.box_id > 0 && r.box_id <= 0xffffffff,
            'Invalid stamina chest identity',
            ErrorCode.InvalidArgument,
        )
        const run = c.state.entrust?.run
        ensure(run, 'Stamina chest does not exist', ErrorCode.StaminaBoxNotExist)
        // Current pageDungeonReward sends9979 for material/weekly/crisis.
        // Ordinary commission cancellation uses its separate local event.
        ensure(
            ['material', 'weekly', 'crisis'].includes(run.kind),
            'Unsupported stamina chest give-up mode',
            ErrorCode.FunctionClosed,
        )
        ensure(run.map_id === c.state.world.map_id, 'Not in stamina chest map', ErrorCode.NotInMap)
        const chest = catalog.chest(run.entrust_id, run.kind)
        ensure(r.box_id === chest.id, 'Stamina chest does not exist', ErrorCode.StaminaBoxNotExist)
        ensure(run.battle_complete && !run.chest_claimed, 'No unclaimed stamina chest', ErrorCode.StaminaBoxNotExist)
        if (!entrustChestGivenUp(c.tables, run)) {
            ensure(
                Number.isSafeInteger(run.instance_id) &&
                    run.instance_id > 0 &&
                    Number.isSafeInteger(c.now) &&
                    c.now >= 0,
                'Invalid stamina chest instance',
                ErrorCode.GameConfig,
            )
            requireChestTime(run, chest, c.now)
            finishChestPause(run, campaignReceiptMillis(c))
            run.chest_given_up = { instance_id: run.instance_id, box_id: chest.id, at: c.now }
            run.stage_index = catalog.stages(run.entrust_id, run.kind).at(-1).index + 1
        } else
            ensure(
                run.chest_given_up.box_id === chest.id,
                'Stamina chest give-up identity mismatch',
                ErrorCode.GameConfig,
            )
        // A give-up never increments the opening count or grants rewards.
        syncClosedChest(c, loadedSoloChestStage(tables, c.state))
        return {}
    })
    on('EntrustStarReward', (c, r) => {
        const ids = [...new Set([r.reward_id, ...(r.reward_id_list ?? [])].filter(Boolean))]
        const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
        const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
        ensure(
            ids.length > 0 && ids.length <= 64 && ids.every((id) => uint(id) && id > 0),
            'Invalid entrust reward selection',
        )
        const entrust = (c.state.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }),
            rewards = [],
            plans = [],
            counts = new Map(),
            saved = entrust.starRewards ?? {},
            claims = {}
        ensure(object(entrust) && object(saved), 'Malformed entrust star reward ledger', ErrorCode.GameConfig)
        for (const [key, receipt] of Object.entries(saved)) {
            // Old capture imports used a nonexistent group_id, leaving at
            // most one surviving row under the literal key "undefined".
            const legacy = key === 'undefined'
            ensure(
                object(receipt) &&
                    uint(receipt.reward_id) &&
                    receipt.reward_id > 0 &&
                    (legacy || String(receipt.reward_id) === key) &&
                    uint(receipt.reward_time ?? (legacy ? 0 : undefined)),
                'Malformed entrust star claim receipt',
                ErrorCode.GameConfig,
            )
            if (receipt.reward_time > 0 && (!legacy || !claims[receipt.reward_id])) claims[receipt.reward_id] = receipt
        }
        for (const id of ids) {
            const row = tables.find('dungeon_entrust_reward', id)
            ensure(row, 'Entrust star reward unavailable', ErrorCode.EntrustStarConfigNone)
            ensure(
                uint(row.dungeonEntrustType) && row.dungeonEntrustType > 0,
                'Malformed entrust reward mode',
                ErrorCode.GameConfig,
            )
            ensure(
                [1, 3].includes(row.dungeonEntrustType),
                'Entrust star reward mode is not implemented',
                ErrorCode.FunctionClosed,
            )
            if (claims[id]) {
                ensure(
                    row.dungeonEntrustType === 3,
                    'Entrust star reward already claimed',
                    ErrorCode.EntrustStarAlready,
                )
                continue
            }
            ensure(
                uint(row.starNum) &&
                    uint(row.dungeonEntrustGroup) &&
                    row.dungeonEntrustGroup > 0 &&
                    Number.isSafeInteger(row.timelimit ?? 0) &&
                    typeof row.reward === 'string',
                'Malformed entrust star reward definition',
                ErrorCode.GameConfig,
            )
            ensure(!(row.timelimit ?? 0), 'Timed star reward model is not implemented', ErrorCode.FunctionClosed)
            let total
            if (row.dungeonEntrustType === 3) {
                if (!counts.has(row.dungeonEntrustGroup))
                    counts.set(
                        row.dungeonEntrustGroup,
                        teachingGroupCompleted(tables, c.state, row.dungeonEntrustGroup),
                    )
                total = counts.get(row.dungeonEntrustGroup)
            } else {
                ensure(object(entrust.records ?? {}), 'Malformed area entrust star records', ErrorCode.GameConfig)
                total = Object.values(entrust.records ?? {}).reduce((sum, record) => {
                    ensure(object(record), 'Malformed area entrust completion record', ErrorCode.GameConfig)
                    const value = record.group_id === row.dungeonEntrustGroup ? record.entrust_star : 0
                    ensure(uint(value), 'Malformed area entrust star total', ErrorCode.GameConfig)
                    return sum + value
                }, 0)
            }
            ensure(uint(total), 'Malformed entrust star completion total', ErrorCode.GameConfig)
            ensure(total >= row.starNum, 'Entrust star requirement not reached', ErrorCode.EntrustStarNotReached)
            plans.push({ id, rewards: parseRewards(row.reward) })
        }
        if (plans.length)
            ensure(
                uint(c.now) && c.now > 0,
                'Entrust star reward time is outside its wire range',
                ErrorCode.InvalidTime,
            )
        for (const plan of plans) {
            rewards.push(...grantRewards(tables, c.state, plan.rewards))
            claims[plan.id] = { reward_id: plan.id, reward_time: c.now }
        }
        c.state.entrust = { ...entrust, starRewards: claims }
        // Current rewards are diamonds. The dispatcher's 5008 already carries
        // the final balance. Preserve the full path for other reward families.
        if (rewards.some((item) => item.itemtype !== 10 || item.itemid !== 1)) syncPlayer({ ...c, push: c.pushBefore })
        // rsp_entrustReward merges by ID. Confirm all requested receipts on
        // retry, but only a fresh login needs the complete claim history.
        c.pushBefore('CSProtoEntrustStarRewardSync', { data: ids.map((id) => claims[id]) })
        return { rewards, src: rewards.length ? rewardSource(tables, 'entrustStarReward') : undefined }
    })
}

export function beginMaterialStoryInteraction(c, objectId) {
    if (!beginMaterialStory(c, objectId)) return false
    const run = c.state.entrust.run
    ensureEntrustSceneObjects(c.tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
    syncEntrust({ ...c, pushBefore: c.push }, run)
    worldSync(c, {}, 19, false)
    syncEntrustEnemyBattle(c)
    c.push('SCProtoPlayerStoryStart', materialStoryStartPayload(run.materialStory))
    return true
}
