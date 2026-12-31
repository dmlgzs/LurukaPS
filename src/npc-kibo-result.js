import { naturalNpcConditionSettlement, recordNpcDuelConditionSettlement } from './npc-duel-condition-progress.js'
import { recordCrisisTrigger } from './crisis-surprise.js'
import { notifyActive, recordActiveProgress } from './daily-active.js'
import { recordNpcRosterElementCompletion } from './npc-duel-roster-progress.js'
import { recordNpcEndAlive } from './npc-end-alive-progress.js'
import { recordNpcSingleKiboKill } from './npc-single-kibo-kill-progress.js'
import { notifyNpcRosterAchievements, notifyConditionAchievements } from './achievements.js'

import { ErrorCode } from './error-codes.js'
import { recordNoviceDuelVictory } from './novice-duel-victory.js'
import { recordNoviceNpcEventWin } from './novice-duel-events.js'
import { recordNoviceNpcSpeciesWin } from './novice-duel-species.js'
import { NoviceTasks, taskManualModel } from './novice-tasks.js'
import { arenaScoreOutcome, arenaOutcomeTime } from './npc-kibo-outcome-time.js'
import { recordNoviceDuelFeverOutcome } from './novice-duel-fever.js'
import { stopArenaCasts } from './npc-kibo-interrupt.js'
import { arenaContext, arenaSimulationMillis } from './npc-kibo-time.js'
import { publishNpcArenaClock } from './npc-kibo-campaign-clock.js'
import { advanceArenaScores } from './npc-kibo-clock.js'
import { stopArenaPetAI } from './npc-kibo-pet-ai.js'
import { publishArenaStatistics } from './npc-kibo-statistics.js'
import { ensure, syncPlayer, syncPets } from './handlers/common.js'
import { grantRewards, parseRewards } from './rewards.js'
import { WorldObjectCatalog } from './world-objects.js'
import { refreshTaskProgress, taskSnapshot } from './tasks.js'
import { unlockTriggeredTasks } from './task-triggers.js'
import { duelAreaLevel, duelProgressSnapshot, duelRecordSnapshot, recordDuelWin } from './kibo-duel-progress.js'
import { rewardSource } from './reward-source.js'
import { duelAreaClaims } from './kibo-duel-area-levels.js'
import { selectedArenaGroup } from './npc-kibo-duel.js'
import { notifyJourney } from './journey.js'
import { withoutArenaOrigins } from './npc-kibo-origins.js'
import { clearArenaStageBuffs } from './npc-kibo-stage-buffs.js'
import { beginNpcArenaSettlement } from './npc-kibo-presentation.js'
import { cancelArenaSummonPresentation } from './npc-arena-summon-presentation.js'

export function npcArenaOutcome(state, now) {
    const run = state.combat?.npcDuel
    if (!run || run.result || state.multiCampaign?.arena_status !== 4) return null
    const terminal = arenaScoreOutcome(run)
    if (terminal) return { result: terminal.result, reason: terminal.reason }
    if (run.scores[1] <= 0 && run.scores[2] <= 0) return { result: 3, reason: 1 }
    if (run.scores[2] <= 0) return { result: 1, reason: 1 }
    if (run.scores[1] <= 0) return { result: 2, reason: 1 }
    // CBT3 guide_words: at timeout the side with more remaining points wins.
    if (!run.pause && !run.summon_perform?.paused && run.end_at && now >= run.end_at)
        return { result: run.scores[1] === run.scores[2] ? 3 : run.scores[1] > run.scores[2] ? 1 : 2, reason: 2 }
    return null
}

function notifyProgress(c, won, priorAreas) {
    const progress = duelProgressSnapshot(c.tables, c.state)
    // 10740 merges individual records and regions. The lock list, unlike
    // the region dictionary, is replaced as a whole by the client.
    if (won)
        progress.area_infos = progress.area_infos.filter((row) => {
            const old = priorAreas?.[row.id]
            return c.state.kiboDuelAreas?.[row.id] && (row.exp !== old?.exp || row.lvl !== old?.lvl)
        })
    c.pushBefore('CSProtoKiboDuelGroupInfoSync', {
        use_slot: won?.kiboLock ? 0 : (c.state.kiboDuelSlot ?? 1),
        records: won ? duelRecordSnapshot(c.state, won.id) : [],
        ...progress,
    })
    const changed = refreshTaskProgress(c.tables, c.state)
    const newTasks = unlockTriggeredTasks(c.tables, c.state, c.now)
    if (newTasks.length) c.pushBefore('CSProtoTaskSync', { ...taskSnapshot(c.tables, c.state), new_task_ids: newTasks })
    else if (changed.length) c.pushBefore('CSProtoTaskSync', { tasks: changed })
    // NPC results can originate in a shallow deferred tick, outside Game's
    // ordinary novice notify path. Separate mutable completion receipts first.
    if (taskManualModel(c.tables) === 'novice') {
        if (c.state.noviceTasks)
            c.state.noviceTasks = {
                ...c.state.noviceTasks,
                claimedTasks: { ...c.state.noviceTasks.claimedTasks },
                claimedGroups: { ...c.state.noviceTasks.claimedGroups },
                completedTasks: { ...c.state.noviceTasks.completedTasks },
            }
        new NoviceTasks(c.tables).notify(c)
    } else notifyJourney(c, 'KiboDuel')
}

function publishVictoryInventory(c, rewards, stacks) {
    // Current NPC loot only touches item stacks, party XP and area XP.
    // Keep the full projection for other reward types added by future tables.
    if (!rewards.length) return
    const areas = c.tables.get('kibo_duel_area_type')
    const currencies = new Set()
    for (const r of rewards) {
        if (r.itemtype === 3 || (r.itemtype === 10 && r.itemid === 14)) continue
        if (r.itemtype !== 10 || !areas.some((row) => row.currencyId === r.itemid)) {
            syncPlayer({ ...c, push: c.pushBefore })
            return
        }
        currencies.add(r.itemid)
    }
    if (!stacks.size && !currencies.size) return
    c.pushBefore('CSProtoSyncPlayerData', {
        ...(stacks.size && { sbag_infos: { items: [...stacks.values()] } }),
        ...(currencies.size && {
            attr_infos: { attrs: c.state.player.attr_infos.attrs.filter((r) => currencies.has(r.attr_id)) },
        }),
    })
}

function grant(c, rewards, guids, grantedStacks) {
    if (!rewards.length) return { rewards: [], pet_exp: [] }
    const context = {
        petGuids: guids,
        petExpChanges: [],
        grantedStacks,
        petExpProfiles: grantedStacks ? new Map() : undefined,
    }
    const granted = grantRewards(c.tables, c.state, rewards, 0, context)
    const changes = new Map()
    for (const info of context.petExpChanges) {
        const first = changes.get(info.pet_guid)
        changes.set(info.pet_guid, first ? { ...info, old_lv: first.old_lv, old_exp: first.old_exp } : info)
    }
    // The timer owns asset sync. 10752 already uses dispatch's ordinary
    // player and pet deltas. Trial slots do not produce inventory profiles.
    const pet_exp = [...changes.values()]
    if (pet_exp.length) {
        const publish = () => c.pushBefore('CSProtoLvUpPetSync', { infos: pet_exp })
        const upgraded = pet_exp.filter((info) => info.now_lv > info.old_lv).length
        // 1003 first win: 6602 precedes 6505, then 6601 and the updated 6517 profiles.
        if (upgraded && recordActiveProgress(c.tables, c.state, 15002, upgraded, c.now))
            notifyActive(c, { beforeSync: publish })
        else publish()
    }
    if (grantedStacks) {
        if (granted.some((row) => [5, 30].includes(row.itemtype))) syncPets({ ...c, push: c.pushBefore })
        else if (pet_exp.length)
            c.pushBefore('CSProtoPetInfoSync', { pet_infos: { pets: [...context.petExpProfiles.values()] } })
    }
    return { rewards: granted, pet_exp }
}

export function settleNpcArena(c, outcome) {
    c = arenaContext(c)
    cancelArenaSummonPresentation(c)
    advanceArenaScores(c)
    outcome = npcArenaOutcome(c.state, c.now) ?? outcome
    if (c.memoryDraft && (outcome?.result === 1 || naturalNpcConditionSettlement(c, outcome)))
        Object.assign(c.state, structuredClone(c.state))
    const run = c.state.combat?.npcDuel
    ensure(run && run.map_id === c.state.world.map_id, 'No active NPC arena')
    if (run.result) return run.result
    ensure(outcome && [1, 2, 3].includes(outcome.result), 'NPC arena result is not proven')
    publishArenaStatistics(c, true)
    const duel = c.tables.find('kibo_duel', run.duel_id)
    // Combat outcome and pause calculations need milliseconds. Calendar
    // conditions, task timestamps and account notifications use whole seconds.
    const account = Number.isInteger(c.now) ? c : { ...c, now: Math.floor(c.now) }

    const timing = arenaOutcomeTime(c, outcome)
    const activeNow = timing.known ? timing.atMs / 1000 : arenaSimulationMillis(c) / 1000
    const elapsed = Math.max(0, activeNow - (run.regular_started_at ?? activeNow))
    const remaining = Math.max(0, Number(duel.time) - elapsed)
    const old = c.state.kiboDuelRecords?.[duel.id]
    // Wire eligibility survives a loss; reward credit still requires the win branch below.
    const first = !(Number(old?.success_time) > 0)
    let mask = 0,
        granted = { rewards: [], pet_exp: [] }
    const goals = String(duel.challenge || '')
        .split('|')
        .filter(Boolean)
    if (outcome.result === 1) {
        goals.forEach((text, index) => {
            const [kind, seconds] = text.split('#').map(Number)
            ensure(
                kind === 50001 && Number.isFinite(seconds),
                'NPC duel challenge rule unavailable',
                ErrorCode.GameConfig,
            )
            if (remaining >= seconds) mask |= 1 << index
        })
    }
    const result = {
        ...outcome,
        star: mask,
        // Current ExitStage displays elapsed battle time, not challenge time left.
        clearance_time: String(Math.floor(elapsed)),
        is_first: first,
        is_competition: false,
    }
    // Queue this attempt before changing the client's previous-best,
    // reward and level caches. A failed transaction emits no frames.
    c.pushBefore('SCProtoKiboDuelArenaResultInfoSync', result)
    const conditionChanged = recordNpcDuelConditionSettlement(c, duel, outcome)
    if (conditionChanged) recordCrisisTrigger(account, 12050)
    if (recordNpcRosterElementCompletion(c, duel, outcome)) notifyNpcRosterAchievements(account)
    if (recordNpcEndAlive(c, duel, outcome)) notifyConditionAchievements(account, 'npc-end-alive')
    if (recordNpcSingleKiboKill(c, duel, outcome)) notifyConditionAchievements(account, 'npc-single-kibo-kill')
    recordNoviceDuelFeverOutcome(c, duel, outcome)
    if (outcome.result === 1) {
        if (recordNoviceDuelVictory(c, duel, mask)) notifyConditionAchievements(account, 'duel-victories')
        recordNoviceNpcEventWin(c, duel, outcome)
        recordNoviceNpcSpeciesWin(c, duel, outcome)
        const previousMask = c.state.kiboDuelChallengeClaims?.[duel.id] ?? old?.star ?? 0
        const newMask = mask & ~previousMask
        // firstLoot is first-clear bonus; commonReward is the configured
        // repeatable victory reward. Never award either on loss/surrender.
        const rewards = [...parseRewards(duel.commonReward), ...(first ? parseRewards(duel.firstLoot) : [])]
        const drops = newMask ? new WorldObjectCatalog(c.tables) : null
        const tiers = String(duel.challengeReward || '')
            .split('|')
            .filter(Boolean)
            .map(Number)
        ensure(tiers.length === goals.length, 'NPC challenge reward mapping unavailable', ErrorCode.GameConfig)
        tiers.forEach((drop, index) => {
            if (newMask & (1 << index)) rewards.push(...drops.drops(drop, c.randomInt))
        })
        const priorAreas = c.state.kiboDuelAreas,
            stacks = new Map()
        granted = grant(
            account,
            rewards,
            Object.values(run.actors)
                .filter((actor) => actor.camp === 1)
                .map((actor) => actor.source_guid),
            stacks,
        )
        recordDuelWin(c.state, duel, elapsed, mask)
        ;(c.state.kiboDuelChallengeClaims ??= {})[duel.id] = previousMask | mask
        notifyProgress(account, duel, priorAreas)
        publishVictoryInventory(c, rewards, stacks)
    } else if (conditionChanged) notifyProgress(account)
    const settlementSeconds = Number(
        c.tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_SETTLEMENT_TIME')?.value,
    )
    // TIME is the FINISH wait; DELAY is the separate stage3 presentation.
    ensure(
        Number.isSafeInteger(settlementSeconds) && settlementSeconds >= 0 && settlementSeconds <= 0x7fffffff,
        'NPC settlement duration unavailable',
        ErrorCode.GameConfig,
    )
    // These are latched HUD flags, independent of the active element
    // ledger. Time spent in the settlement animation cannot open a stage.
    const result_stage = {
        cost_change: !!run.cost_stage_sent,
        in_speed_stage: !!run.fever_sent,
        status_elapsed_time: '0',
    }
    stopArenaPetAI(c)
    clearArenaStageBuffs(c)
    c.state.combat.npcDuel = {
        ...withoutArenaOrigins(c.state.combat.npcDuel),
        pet_ai: c.state.combat.npcDuel.pet_ai,
        result,
        result_stage,
        pause: undefined,
        finished_at: c.now,
        exit_at: c.now + settlementSeconds,
        reward_receipt: { ...granted, src: rewardSource(c.tables, 'kiboDuelComplete') },
    }
    c.state.multiCampaign.arena_status = 5
    publishNpcArenaClock(c)
    c.pushBefore('CSProtoKiboDuelFightingInfoSync', {
        id: duel.id,
        status: 4,
        star: mask,
        start_time: Math.floor(activeNow - elapsed),
        end_time: Math.floor(activeNow),
    })
    stopArenaCasts(c, Object.keys(run.in_fight))
    c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
        status: 5,
        ...result_stage,
        status_endtime: settlementSeconds === 0 ? '0' : String(Math.ceil(c.now + settlementSeconds)),
        enter_type: 0,
    })
    if (settlementSeconds === 0) beginNpcArenaSettlement(c)
    return result
}

export function registerNpcArenaResults(on, tables) {
    on('KiboDuelBattleFinish', (c) => {
        c = arenaContext(c)
        // Client status/time are telemetry, not proof of a victory.
        settleNpcArena(c)
        return {}
    })
    on('KiboDuelSurrender', (c) => {
        c = arenaContext(c)
        // Current QuitKiBoDuel sends a masked11710. Official replies first,
        // then drives the result page with11806 and the terminal stage batch.
        settleNpcArena({ ...c, pushBefore: c.push }, { result: 2, reason: 3 })
        return {}
    })
    on('KiboRealStart', (c) => {
        c = arenaContext(c)
        ensure(
            (c.state.combat?.npcDuel?.regular_started_at && c.state.multiCampaign?.arena_status === 4) ||
                (c.state.multiCampaign?.arena_status === 6 && c.state.kiboDuelFirstConfirmedAt),
            'Arena first selection is not complete',
        )
        return {}
    })
    on('KiboDuelGetAreaReward', (c, r) => {
        const current = duelAreaLevel(tables, c.state, r.area)
        ensure(Number.isInteger(r.lvl) && r.lvl > 0, 'Invalid duel reward level', ErrorCode.InvalidArgument)
        ensure(current >= r.lvl, 'Duel area reward is locked', ErrorCode.KiboDuelAreaLvl)
        const row = tables
            .get('kibo_duel_area_level')
            .find((level) => level.areaType === r.area && level.level === r.lvl)
        ensure(row, 'Missing duel reward level', ErrorCode.GameConfig)
        const src = rewardSource(tables, 'kiboDuelArea')
        const area = c.state.kiboDuelAreas?.[r.area]
        if (!area && r.lvl === 1 && !row.reward) return { rewards: [], src }
        ensure(area, 'Missing duel area record', ErrorCode.GameConfig)
        const claims = duelAreaClaims(area)
        if (claims.includes(r.lvl)) return { rewards: [], src }
        const group = selectedArenaGroup(c.state)
        const result = grant(
            c,
            parseRewards(row.reward),
            (group?.pet_guids ?? []).filter((pet) => !pet.is_trial).map((pet) => pet.id),
        )
        area.got_lvl_reward = [...claims, r.lvl]
        notifyProgress(c)
        return { rewards: result.rewards, src }
    })
}
