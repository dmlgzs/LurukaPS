import { acceptHeroFoodPause } from '../hero-food.js'
import { pauseCatchThrows } from '../catch-card-reservations.js'
import { settleCombatEnergy } from '../combat-energy.js'
import { recordSpecialMiss } from '../special-miss-progress.js'
import { recordLocalCampaignStory } from '../campaign-playable-story.js'
import { isPreviousTrialActor } from './trial-groups.js'
import { ensure } from './common.js'
import { effectiveFormationManager } from '../formation-scope.js'
import { recordTaskBehaviour } from '../task-events.js'
import { recordBattleMessage } from '../battle-message-events.js'
import { recordPhotoExploration } from '../photo-exploration.js'
import { recordHeroPhoto } from '../hero-photo-progress.js'
import { recordDormClientBehaviour } from '../dorm-client-progress.js'
import { recordUiClientBehaviour } from '../ui-client-progress.js'
import { recordTaskLimit, taskLimitKey, verifyClientCondition } from '../task-limits.js'
import { recordOpenPage } from '../open-page-progress.js'
import { storyCampaignSnapshot, traceStoryCampaignTask } from '../story-campaign.js'
import { endSceneTransition } from '../scene-transition.js'
import { loadCultTrialScene, expireCultTrialRequest } from '../cult-trial.js'
import { syncLoadedNpcArena } from './kibo-duel.js'
import { updateNpcArenaPause } from '../npc-kibo-pause.js'
import { changePlayerTitle, playerTitleList } from '../player-titles.js'
import { restoreWorldEventRuntime } from '../world-event-runtime.js'
import { tickServerBreaks } from '../combat-break.js'
import { updateAbyssPause } from '../abyss-clock.js'
import { updateMaterialCampaignPause } from '../material-campaign-clock.js'
import { updateCultPause } from '../cult-trial-clock.js'
import { updateWorldCampaignPause } from '../world-campaign-clock.js'
import { expireStoryWaveRequest } from './story-campaign.js'
import { reconcileHeroCooldownPause } from '../hero-cooldowns.js'
import { recordWorldTime } from '../world-time.js'
import { ErrorCode } from '../error-codes.js'
export function registerClientState(on, store) {
    on(
        'GamePause',
        (c, r) => {
            const gameTime = String(r.game_time ?? '0')
            const arena = c.state.combat?.npcDuel
            if (r.operate && arena?.map_id === c.state.world.map_id)
                ensure(
                    !arena.result &&
                        [3, 4].includes(c.state.multiCampaign?.arena_status) &&
                        (!arena.summon_perform || arena.pause),
                    'NPC arena presentation or settlement cannot be paused',
                    ErrorCode.PlayerPauseErr,
                )
            settleCombatEnergy(c)
            const accepted = () => {
                settleCombatEnergy(c)
                reconcileHeroCooldownPause(c)
                acceptHeroFoodPause(c)
                pauseCatchThrows(c)
                return { operate: c.state.world.pause.operate, game_time: c.state.world.pause.game_time }
            }
            if (updateNpcArenaPause(c, r)) return accepted()
            // Settle the final partial interval under the old pause state. This
            // also covers a resume after no periodic tick ran during the pause.
            tickServerBreaks(c, true)
            if (updateAbyssPause(c, r)) return accepted()
            if (updateMaterialCampaignPause(c, r)) return accepted()
            if (c.state.cultTrial && expireCultTrialRequest({ ...c, push: c.pushBefore })) {
                c.state.world.pause = { operate: !!r.operate, game_time: gameTime, updated_at: c.now }
                return accepted()
            }
            if (updateCultPause(c, r)) return accepted()
            if (c.state.storyCampaign?.wave_deadline_ms) expireStoryWaveRequest(c)
            if (updateWorldCampaignPause(c, r)) return accepted()
            c.state.world.pause = { operate: !!r.operate, game_time: gameTime, updated_at: c.now }
            return accepted()
        },
        { local: true, planSync: true, kernel: 'scene' },
    )
    on(
        'WorldTimeSync',
        (c, r) => {
            if (recordWorldTime(c.state, r.world_time)) c.state.world.world_time_updated_at = c.now
            return {}
        },
        { local: true, planSync: true },
    )
    on('MultiCampaignPlayerLoaded', (c) => {
        endSceneTransition(c.state)
        c.state.world.client_loaded = true
        c.state.world.loaded_at = c.now
        restoreWorldEventRuntime(c)
        syncLoadedNpcArena(c)
        if (c.state.cultTrial?.map_id === c.state.world.map_id && [2, 3, 4].includes(c.state.cultTrial.status))
            loadCultTrialScene(c)
        const run = c.state.storyCampaign
        // ClientReadyTask sends 9596 even when there is no timer sending 9509.
        // Scene switches discard this marker. It never starts a wave timer.
        if (run?.status === 2 && run.map_id === c.state.world.map_id) run.loading_complete_at ??= c.now
        if (
            run?.status === 2 &&
            run.task_ids?.length &&
            run.map_id === c.state.world.map_id &&
            run.task_context_loaded_map !== run.map_id
        ) {
            // DungeonTaskRuntime.Start clears its task-sync readiness during
            // entry. Re-publish the active dungeon context after scene load,
            // so the initial trace/target is not lost before listeners exist.
            run.task_context_loaded_map = run.map_id
            const current = traceStoryCampaignTask(c.state)
            c.push('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
            c.push('CSProtoTaskSync', {
                tasks: c.state.tasks.filter((task) => run.task_ids.includes(task.task_id)),
                trace_id: current?.task_id,
                trace_list: current ? [current.task_id] : [],
                task_records: (c.state.taskRecords ?? []).filter((record) => run.task_ids.includes(record.task_id)),
            })
        }
    })
    on('SwitchGroupControlEnd', (c, r) => {
        const manager = effectiveFormationManager(c.state, true)
        ensure(manager, 'Control completion without active manager', ErrorCode.CurGroupMgrInvilid)
        const g = manager.groups.find((row) => row.id === manager.cur_group)
        ensure(g, 'Control completion without active formation', ErrorCode.CurGroupInvilid)
        const member = r.uuid && r.uuid !== '0' && g.heros.some((h) => h.hero_id === r.uuid)
        if (!member && isPreviousTrialActor(c.state, r.uuid)) return
        ensure(member, 'Control completion not in active group', ErrorCode.HeroNotInGroup)
        if (g.control === r.uuid && c.state.world.control_ready !== r.uuid) c.state.world.control_ready = r.uuid
    })
    on('ChatGetIsolateList', (c) => ({
        isolates: c.state.chatIsolation?.isolates ?? [],
        lists: c.state.chatIsolation?.lists ?? [],
    }))
    on('VerifyClientCondition', verifyClientCondition)
    on('ClientBehaviourRecord', (c, r) => {
        if (r.key === taskLimitKey) return recordTaskLimit(c, r)
        ensure((r.args ?? []).length <= 64, 'Too many telemetry arguments')
        if (recordOpenPage(c, r)) return {}
        if (recordDormClientBehaviour(c, r)) return {}
        if (recordUiClientBehaviour(c, r)) return {}
        if (recordSpecialMiss(c, r)) return {}
        if (recordPhotoExploration(c, r)) return {}
        if (recordHeroPhoto(c, r)) return {}
        if (recordBattleMessage(c, r)) return {}
        if (recordLocalCampaignStory(c, r) || recordTaskBehaviour(c, r)) return {}
        const records = (c.state.clientBehaviour ??= [])
        records.push({ key: r.key ?? 0, args: r.args ?? [], time: c.now })
        if (records.length > 32) records.splice(0, records.length - 32)
        return {}
    })
    on('TitleGetList', (c) => playerTitleList(store, c.tables, c.id))
    on('TitleChange', changePlayerTitle)
    on('GetMaxArealine', (c, r) => {
        ensure(Number.isInteger(r.area_id) && r.area_id > 0, 'Invalid area')
        c.push('CSProtoMaxArealineSync', { area_id: r.area_id, max_arealine: 1 })
    })
}
