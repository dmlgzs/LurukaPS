import { growupTrialAttributeChanges, applyGrowupTrialOtherRewards } from '../growup-trial-rewards.js'
import { settleGrowupExamFinance } from '../growup-finance.js'
import { growupTrialAvailable } from '../growup-definition-index.js'
import { publishCultClock } from '../cult-trial-clock.js'
import { acceptCultRankRun, nextCultRankInstance } from '../cult-rank-progress.js'
import { commitPermanentEnding } from '../growup-permanent.js'
import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { worldSync, WORLD_MAP_CMD_ENTER, publishDungeonMapQuit } from './world.js'
import { snapshotDungeonParty, restoreDungeonParty } from '../dungeon-party-return.js'
import { syncBattle, syncDungeonEntryBattle, syncDungeonReturnBattle } from '../battle.js'
import { getCultTrialGroup } from '../cult-trial-query.js'
import {
    cultTrialRoute,
    cultTrialSnapshot,
    ensureCultTrialScene,
    expireCultTrialRequest,
    publishCultTrialResult,
    syncCultTrialWave,
} from '../cult-trial.js'
import { ensureCultFormation, publishCultFormation, clearCultFormation } from '../cult-formation.js'
import { trialPayload } from './trial-groups.js'
import { takePresentationReturn } from '../presentation-return.js'
import { selectCultArchive } from '../cult-archive-trial.js'
import { growupArchiveSnapshot, restoreCultArchiveDisplay, syncCultHistoryOnReset } from '../growup-archive.js'
import { sweepCultTrial } from '../cult-trial-sweep.js'
import { cultTrialAttributeChanges } from '../growup-reward-modifiers.js'
export function enterCultTrialScene(c, r = {}) {
    const run = c.state.cultTrial
    ensure(
        run && c.state.world.map_id === run.map_id && (!r.scene_id || r.scene_id === run.map_id),
        'Cultivation trial scene is not active',
    )
    ensureCultTrialScene(c.tables, c.state, c.now, c.receivedAtMs ?? c.arena_now_ms)
    ensureCultFormation(c.tables, c.activityCatalog, c.state, c.id)
    publishCultFormation(c)
    publishCultClock(c)
    c.pushBefore('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state, { entering: !run.archive_id }))
    worldSync({ ...c, push: c.pushBefore }, {}, WORLD_MAP_CMD_ENTER, true, { preparedDungeonInfo: true })
    syncBattle({ ...c, push: c.pushBefore })
    return {}
}
export function exitCultTrial(c) {
    const run = c.state.cultTrial
    ensure(run, 'No active cultivation trial')
    c.pushBefore('CSProtoCampaignInfoSync', { ...cultTrialSnapshot(c.state), status: 1 })
    const returning = { ...c, push: c.pushBefore }
    publishDungeonMapQuit(returning)
    const g = c.state.activities?.[run.activity_id]?.growup
    const completed = !run.archive_id && g?.cur_stage === 4 && g.cur_growup_trail_stage === 4
    const destination =
        completed && c.tables.find('world_city', run.return_world.map_id)?.type === 29
            ? takePresentationReturn(c.tables, c.state)
            : run.return_world
    Object.assign(c.state.world, destination)
    const restored = clearCultFormation(c.state)
    delete c.state.cultTrial
    restoreCultArchiveDisplay(c.state, run, c.pushBefore)
    delete c.state.combat
    const publishWorld = worldSync(returning, {}, WORLD_MAP_CMD_ENTER, true, { deferPublish: true })
    if (c.tables.find('world_city', destination.map_id)?.type === 29)
        c.state.world.presentation_dungeon_id = run.dungeon_id
    restoreDungeonParty(returning, run.return_party)
    syncDungeonReturnBattle(returning, publishWorld)
    c.pushBefore('CSProtoTrialDatas', trialPayload(c.state))
    if (restored) c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [restored] })
    return {}
}
export function endCultTrialScene(c, r) {
    ensure(c.state.cultTrial && [1, 3, 4].includes(r.result), 'Invalid cultivation trial result')
    if (expireCultTrialRequest({ ...c, push: c.pushBefore })) return {}
    if (
        c.state.cultTrial.timeout_at_ms ||
        c.state.cultTrial.status === 3 ||
        (c.state.cultTrial.archive_id && c.state.cultTrial.result_published)
    ) {
        publishCultClock(c)
        c.pushBefore('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state))
        return {}
    }
    ensure(r.result !== 3 || c.state.cultTrial.battle_complete, 'Cultivation trial enemies are still alive')
    ensureCultTrialScene(c.tables, c.state, c.now, c.receivedAtMs ?? c.arena_now_ms)
    if (r.result !== 3) c.state.cultTrial.status = r.result
    if (r.result === 4) c.state.cultTrial.end_time ??= c.now
    if (c.state.cultTrial.archive_id && r.result === 4) c.state.cultTrial.battle_complete = true
    // Rebuild the client's archive and best before 9505 opens settlement.
    publishCultTrialResult(c.state.cultTrial.archive_id ? { ...c, push: c.pushBefore } : c)
    publishCultClock(c)
    c.pushBefore('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state))
    return {}
}
export function registerCultTrial(on, tables, catalog) {
    on('SweepCultTrial', (c, r) => sweepCultTrial(c, r, catalog))
    const start = (c, r, restart = false) => {
        const old = c.state.cultTrial
        if (old) {
            ensure(
                old.map_id === c.state.world.map_id,
                'No active cultivation trial on this map',
                ErrorCode.NotInCultTrial,
            )
            ensure(
                old.activity_id === r.activity_id &&
                    old.trial_id === r.trial_id &&
                    (old.archive_id || 0) === (r.archive_id || 0),
                'Another cultivation trial is active',
                ErrorCode.CultTrailSelectTrialNotEqual,
            )
        }
        const { row, entry } = catalog.require(c.state, c.now, r.activity_id, [60])
        ensure(!row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId), 'Complete cultivation guide first')
        const { trial, route, dungeon, point } = cultTrialRoute(tables, catalog, r.activity_id, r.trial_id),
            archive = r.archive_id ? selectCultArchive(c, row, entry, r, trial, old) : null,
            g = archive ? null : catalog.growup.ensure(entry, row.systemId)
        ensure(
            archive || trial.phase !== 4,
            'Endless cultivation requires a saved archive',
            ErrorCode.ActivityArchiveParamError,
        )
        ensure(
            archive ||
                (g.cur_starting_id > 0 && g.cur_stage === trial.phase && g.cur_growup_trail_stage === trial.phase),
            'Cultivation examination is not ready',
            ErrorCode.CultTrailStageNotEqual,
        )
        if (!archive && trial.phase === 3) {
            ensure(
                g.select_trail_id > 0,
                'Select a cultivation ending before entering',
                ErrorCode.CultTrailNotSelectTrial,
            )
            ensure(
                g.select_trail_id === trial.trialId,
                'Cultivation examination selection differs',
                ErrorCode.CultTrailSelectTrialNotEqual,
            )
        }
        ensure(
            archive || (growupTrialAvailable(g, trial) && catalog.growup.condition(trial.condition, g)),
            'Cultivation trial condition or opening is locked',
            ErrorCode.CultTrailNotUnlock,
        )
        ensure(!c.state.entrust?.run && !c.state.storyCampaign && !c.state.multiCampaign, 'Another dungeon is active')
        if (old && !restart) return enterCultTrialScene(c)
        if (old) clearCultFormation(c.state)
        if (!archive && !old && c.state.world.map_id === catalog.growup.config(row.systemId).sceneID)
            getCultTrialGroup(c, { u32: row.id }, { forEntry: true })
        const w = c.state.world
        const party = old ? old.return_party : snapshotDungeonParty(c)
        if (!old && w.map_id !== route.scene_id) publishDungeonMapQuit({ ...c, push: c.pushBefore })
        c.state.cultTrial = {
            ...(party ? { return_party: party } : {}),
            activity_id: r.activity_id,
            trial_id: r.trial_id,
            dungeon_id: dungeon.id,
            group_id: dungeon.groupId,
            map_id: route.scene_id,
            object_ids: route.object_ids,
            ...(archive ? { archive_id: r.archive_id, archive: structuredClone(archive) } : {}),
            status: 2,
            start_time: c.now,
            instance_id: archive ? nextCultRankInstance(c.state) : (c.state.nextCultTrialInstanceId ?? 1),
            return_world: old?.return_world ?? {
                map_id: w.map_id,
                point_id: w.point_id,
                area_id: w.area_id,
                pos: { ...w.pos },
                angle: w.angle,
            },
        }
        if (archive)
            c.state.cultTrial.rank_acceptance = acceptCultRankRun(catalog, row, trial, c.state.cultTrial, c.now)
        c.state.nextCultTrialInstanceId = c.state.cultTrial.instance_id + 1
        if (g) g.select_trail_id = trial.trialId
        Object.assign(w, tables.position(point))
        ensureCultFormation(tables, catalog, c.state, c.id)
        publishCultFormation(c)
        ensureCultTrialScene(tables, c.state, c.now)
        if (archive) c.pushBefore('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(catalog, c.state, [row.id]))
        else catalog.notify(c, true)
        publishCultClock(c)
        c.pushBefore('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state))
        const entryOutput = { ...c, push: c.push, pushBefore: c.push },
            publishScene = worldSync(
                entryOutput,
                { campaign_start: { group_id: dungeon.groupId, difficulty: dungeon.dungeonGroupOrder } },
                WORLD_MAP_CMD_ENTER,
                true,
                { deferPublish: true, preparedDungeonInfo: true },
            )
        syncDungeonEntryBattle(entryOutput, publishScene)
        return {}
    }
    on('EnterCultTrial', (c, r) => start(c, r))
    on('ReEnterCultTrial', (c, r) => {
        const run = c.state.cultTrial
        ensure(
            run && run.map_id === c.state.world.map_id,
            'No active cultivation trial to restart',
            ErrorCode.NotInCultTrial,
        )
        // Some clients send the empty restart form. Only the active instance
        // can supply its identity; never infer it from a selected examination.
        if (!r.activity_id && !r.trial_id && !r.archive_id)
            r = { activity_id: run.activity_id, trial_id: run.trial_id, archive_id: run.archive_id }
        ensure(
            (r.archive_id || 0) === (run.archive_id || 0),
            'Cultivation restart selection differs from the active archive',
            ErrorCode.ActivityGrowUpInvalidParam,
        )
        ensure(!run.switch_step_accepted, 'Cultivation result already accepted', ErrorCode.CultTrailStageNotEqual)
        return start(c, r, true)
    })
    on('EndlessCultTrialWaves', (c, r) => {
        const run = c.state.cultTrial
        ensure(
            run?.archive_id && run.map_id === c.state.world.map_id,
            'No active archived cultivation trial',
            ErrorCode.NotInCultTrial,
        )
        ensure(
            r.dungeon_id === run.dungeon_id &&
                Number.isSafeInteger(r.waves) &&
                r.waves > 0 &&
                Number.isSafeInteger(r.obj_id) &&
                r.obj_id > 0,
            'Invalid endless cultivation wave report',
            ErrorCode.ActivityGrowUpInvalidParam,
        )
        const wave = catalog.tables
            .get('game_events_cul_trial_wave')
            .find((x) => x.trialId === run.trial_id && x.waveId === r.waves)
        ensure(
            wave && String(wave.worldMapId).split('|').map(Number).includes(r.obj_id),
            'Endless cultivation object does not belong to the reported wave',
            ErrorCode.ActivityGrowUpInvalidParam,
        )
        ensure(
            r.waves <= (run.current_wave ?? 1),
            'Endless cultivation wave is not active',
            ErrorCode.ActivityGrowUpInvalidStage,
        )
        // The Blueprint's native call is indirect. Treat its report as an
        // idempotent resync request, never as proof of enemy death or a win.
        // Loading (9596) and actual combat completion own all wave transitions.
        if (!run.current_wave || run.battle_complete || r.waves <= (run.completed_waves ?? 0)) return {}
        syncCultTrialWave(c)
        return {}
    })
    on('CultTrialSwitchStep', (c, r) => {
        const { row, entry } = catalog.require(c.state, c.now, r.activity_id, [60]),
            g = catalog.growup.ensure(entry, row.systemId),
            run = c.state.cultTrial
        ensure(
            !run?.archive_id,
            'Endless cultivation does not advance normal cultivation',
            ErrorCode.ActivityGrowUpInvalidStage,
        )
        if (run?.switch_step_accepted && run.activity_id === r.activity_id && run.trial_id === r.trial_id) return {}
        const receipt = g.guid + ':' + r.trial_id
        if (
            c.state.acceptedCultTrials?.[receipt] &&
            (!run || (run.activity_id === r.activity_id && run.trial_id === r.trial_id))
        )
            return {}
        ensure(
            run?.activity_id === r.activity_id &&
                run.trial_id === r.trial_id &&
                run.battle_complete &&
                run.status === 3,
            'Cultivation trial is not successfully completed',
        )
        const { trial } = cultTrialRoute(tables, catalog, r.activity_id, r.trial_id)
        ensure(g.cur_stage === trial.phase, 'Cultivation trial does not match current phase')
        const daySnapshot = {
            train_attrs: structuredClone(g.growup_train_attr),
            statuses: structuredClone(g.growup_status),
        }
        run.attr_changes = growupTrialAttributeChanges(c.tables, g, trial, run.star)
        for (const change of run.attr_changes) {
            const target = g.growup_train_attr.find((x) => x.attr_id === change.attr_id)
            target.attr_value = Math.min(
                catalog.growup.config(row.systemId).maxAttr,
                target.attr_value + change.attr_value,
            )
        }
        applyGrowupTrialOtherRewards(catalog.growup, g, trial, run.star, c.randomInt)
        const financial = settleGrowupExamFinance(
            catalog.growup,
            entry,
            row.systemId,
            trial.phase,
            c.now,
            trial.trialId,
        )
        c.state.acceptedCultTrials = { ...c.state.acceptedCultTrials, [receipt]: true }
        run.switch_step_accepted = true
        if (financial.bankrupt) {
            syncCultHistoryOnReset(c, catalog, row, entry, g)
            catalog.notify(c, true)
            return {}
        }
        applyGrowupTrialOtherRewards(catalog.growup, g, trial, run.star, c.randomInt, true)
        const finalBonus = Number(String(trial.finalscore).split('|')[run.star - 1])
        ensure(
            Number.isSafeInteger(finalBonus) && finalBonus >= 0,
            'Missing cultivation trial final score',
            ErrorCode.GameConfig,
        )
        g.final_score = String(BigInt(g.final_score ?? '0') + BigInt(finalBonus))
        if (trial.phase === 3) {
            const completed = catalog.growup.finish(g, row.systemId, trial)
            commitPermanentEnding(c, catalog, row, entry, completed, 'trial-completion')
            if (entry.growupArchive) entry.growupArchive.history_trail_stage = g.cur_growup_trail_stage
            catalog.notify(c, true, { trialHistoryId: entry.growupArchive ? row.id : undefined })
        } else {
            catalog.growup.completeTrialDay(entry, row.systemId, c.randomInt)
            catalog.notifyGrowupTurn(c, row, g, { dayChanged: true, daySnapshot, refreshRun: true })
        }
        // OnClickExitSuccess's ACK callback calls RequestTransfer. Keep the
        // trial context until that transfer arrives rather than disposing the
        // client's ScenarioStage while it is still constructing the request.
        return {}
    })
    on('SelectCultTrial', (c, r) => {
        const { entry, row } = catalog.require(c.state, c.now, r.activity_id, [60]),
            g = catalog.growup.ensure(entry, row.systemId),
            { trial } = cultTrialRoute(tables, catalog, r.activity_id, r.trial_id)
        ensure(
            g.cur_starting_id > 0 &&
                g.cur_stage === trial.phase &&
                g.cur_growup_trail_stage === trial.phase &&
                trial.phase <= 3,
            'This stage cannot select a trial',
            ErrorCode.CurStageCannotSelectTrial,
        )
        ensure(
            !g.select_trail_id || g.select_trail_id === trial.trialId,
            'A different cultivation trial was already selected',
            ErrorCode.AlreadySelectTrial,
        )
        ensure(
            growupTrialAvailable(g, trial) && catalog.growup.condition(trial.condition, g),
            'Cultivation trial is not selectable',
            ErrorCode.CannotSelectTrial,
        )
        g.select_trail_id = trial.trialId
        catalog.notify(c, true)
        return {}
    })
}
