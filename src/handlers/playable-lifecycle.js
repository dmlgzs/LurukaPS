import { petView } from '../roster-draft.js'
import autoRewards from '../../configs/playable-auto-rewards.json' with { type: 'json' }
import { restartPlayableEnemies } from '../playable-enemy-attempts.js'
import { revokePlayableHeroPreparation } from '../playable-hero-preparation.js'
import { currentAutoRunPlayableSources } from '../auto-run-playable-source.js'
import { settleStoryCampaignScene } from './story-campaign.js'
import { recordPetPuzzlePlayableCompletion } from '../pet-puzzle-progress.js'
import { recordPlayableCompletion } from '../playable-completion-progress.js'
import { observeRegionalPlayableExploration, rememberRegionalPlayableFinish } from '../regional-playable-exploration.js'
import {
    prepareCampaignPlayableStart,
    bindCampaignPlayableStart,
    requireCampaignPlayableRun,
    acceptCampaignPlayableFinish,
    playableWire,
} from '../campaign-playable-ledger.js'
import { ErrorCode } from '../error-codes.js'
import { sealStarterPetChoice } from '../starter-pet-choice.js'
import fs from 'node:fs'
import { ensure, syncPlayer } from './common.js'
import { spend, spendCurrency } from '../inventory.js'
import { rewardSource } from '../reward-source.js'
import { displayRewards } from '../reward-display.js'
import { WorldObjectCatalog, dropRowsFor } from '../world-objects.js'
import { TaskGraphs, nodeConditions } from '../tasks.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { registerPlayableResetPosition } from '../playable-reset-position.js'
import { requirePlayableEntryMount } from '../playable-mount.js'
import { readDraftField } from '../dirty-rows.js'

function autoFinishReward(row) {
    if (row.statusRewardGrantMode !== undefined) return row.statusRewardGrantMode === 1
    const drop = autoRewards.dropByPlayable[row.id]
    return drop !== undefined && !row.playScore && String(drop) === row.statusReward
}

// Only confirmed empty rewards are listed here. Unknown missing drops still
// fail; if the original table later supplies a group, its real rewards win.
const emptyScoreRewards = new Set(
    JSON.parse(fs.readFileSync(new URL('../../configs/playable-empty-rewards.json', import.meta.url))).map(
        (row) => row.play_id + ':' + row.drop_id,
    ),
)
export function playableSnapshot(state) {
    const finish = Object.values(readDraftField(state, 'playableFinishes') ?? {}).filter(
        (r) => r.map_id === state.world.map_id,
    )
    return {
        plays: Object.values(readDraftField(state, 'playableRuns') ?? {})
            .filter((r) => r.map_id === state.world.map_id && r.status !== 3)
            .map(playableWire),
        finish_plays: finish.map((r) => r.play_id),
        finish: finish.map(({ play_id, score, reward_info }) => ({ play_id, score, reward_info })),
        step_flags: Object.entries(readDraftField(state, 'playableStageClaims') ?? {})
            .filter(([, entry]) => entry.map_id === state.world.map_id)
            .map(([id, entry]) => ({ play_id: Number(id), flag: entry.flag })),
        all_sync: true,
    }
}
const recoveryGraphs = new WeakMap()
export function recoverInterruptedFlyTravel(tables, state) {
    const id = 62035,
        run = state.playableRuns?.[id]
    if (
        !run ||
        run.map_id !== state.world.map_id ||
        run.status !== 1 ||
        run.finish_step !== 0 ||
        run.sub_datas?.length ||
        state.playableFinishes?.[id]
    )
        return false
    let graphs = recoveryGraphs.get(tables)
    if (!graphs) recoveryGraphs.set(tables, (graphs = new TaskGraphs(tables)))
    const active = (state.tasks ?? []).some((task) =>
        task.nodes.some((node) =>
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).some((condition) => {
                const data = condition.__type_TaskConditionBaseData?.__type_TaskCondCompletePlayableData
                return (
                    condition.conditionId === 2525 &&
                    data?.playableId === id &&
                    data.playableData?.sceneId === run.map_id
                )
            }),
        ),
    )
    if (!active) return false
    // This flight's temporary mount and start callback live only in its graph.
    // Reopening a zero-step RUNNING receipt cannot restore those objects.
    // Return the still-active task to its start interaction; never mark it done.
    // TODO(62035, task106015/8): persist/resume temporary flight runtime if the
    // client protocol exposes a checkpoint; currently only zero-step runs reset.
    delete state.playableRuns[id]
    return true
}
export function registerPlayableLifecycle(on, tables) {
    const world = new WorldObjectCatalog(tables),
        graphs = new TaskGraphs(tables)
    const rememberResetOrigin = registerPlayableResetPosition(on, tables, { world, graphs })
    const configs = tables.indexById('playable')
    const config = (id) => {
        const row = configs.get(id)
        ensure(row, 'Unknown playable', ErrorCode.PlayableNoConf)
        return row
    }
    // A zero stepMax means this playable has no fixed table maximum. The
    // client still sends its completion step (62026 sends step 1 after the
    // five local investigation interactions).
    const requiredStep = (row) => Math.max(1, row.stepMax)
    const stepLimit = (row) => (row.stepMax > 0 ? row.stepMax : 1024)
    // All-sync recycles every unit and destroys graph start subscriptions.
    // Ordinary lifecycle updates must keep the graph waiting for OnRealStart.
    // Login still uses playableSnapshot's full snapshot to rebuild the world.
    const sync = (c, extra = {}) =>
        c.pushBefore('CSProtoPlayableSync', { ...playableSnapshot(c.state), all_sync: false, ...extra })
    const taskForPlayable = (state, playId) =>
        state.tasks?.find((task) => {
            const graph = graphs.get(task.task_id)
            return task.nodes.some((node) =>
                nodeConditions(graph.nodes.get(node.node_id)).some((condition) => {
                    const base = condition.__type_TaskConditionBaseData,
                        d = base?.__type_TaskCondCompletePlayableData
                    return (
                        condition.conditionId === 2525 &&
                        d?.playableId === playId &&
                        (!base.mapData?.sceneId || base.mapData.sceneId === state.world.map_id) &&
                        d.playableData?.sceneId === state.world.map_id
                    )
                }),
            )
        })
    const activeTaskPlayable = (state, playId) => !!taskForPlayable(state, playId)
    const stageRewards = (row) =>
        new Map(
            String(row.stepRewards || '')
                .split('|')
                .filter(Boolean)
                .map((token) => {
                    const [step, drop, ...rest] = token.split('#').map(Number)
                    ensure(
                        !rest.length &&
                            Number.isInteger(step) &&
                            step > 0 &&
                            step < 64 &&
                            step <= stepLimit(row) &&
                            Number.isInteger(drop) &&
                            drop > 0,
                        'Invalid playable stage reward mapping',
                        ErrorCode.GameConfig,
                    )
                    return [step, drop]
                }),
        )
    const markStage = (state, row, map, step) => {
        const ledger = (state.playableStageClaims ??= {})
        const old = ledger[row.id]
        ledger[row.id] = { map_id: map, flag: String(BigInt(old?.flag ?? 0) | (1n << BigInt(step))) }
    }
    const selectPetChoice = (c, row, run, step, drop) => {
        const task = taskForPlayable(c.state, row.id)
        ensure(
            task && tables.get('drop').some((d) => d.dropId === drop && d.type === 30),
            'Invalid playable pet choice drop',
            ErrorCode.GameConfig,
        )
        const key = `${task.task_id}:${c.state.taskEpochs?.[task.task_id] ?? 0}:${row.id}`
        const receipts = (c.state.playableChoiceReceipts ??= {})
        let receipt = receipts[key],
            rewards = []
        if (receipt) {
            ensure(receipt.step === step, 'Playable pet choice already made')
            ensure(
                petView(c.state).some((p) => p.guid === receipt.pet_guid),
                'Recorded playable pet is missing',
                ErrorCode.GameConfig,
            )
        } else {
            rewards = grantRewards(tables, c.state, world.drops(drop, c.randomInt))
            ensure(
                rewards.length === 1 && rewards[0].itemtype === 30,
                'Playable pet choice must grant one pet',
                ErrorCode.GameConfig,
            )
            const pet = petView(c.state).find((p) => p.guid === rewards[0].guid)
            const group = tables.get('pet_rank').find((rank) => rank.petId === pet?.config_id)?.petGroup
            ensure(Number.isInteger(group) && group > 0, 'Playable pet group unavailable', ErrorCode.GameConfig)
            receipt = { step, drop_id: drop, pet_guid: pet.guid, pet_group: group }
            receipts[key] = receipt
            sealStarterPetChoice(
                tables,
                c.state,
                task.task_id,
                c.state.taskEpochs?.[task.task_id] ?? 0,
                row.id,
                receipt,
            )
        }
        run.selected_step = receipt.step
        run.selected_pet_group = receipt.pet_group
        run.selected_pet_guid = receipt.pet_guid
        ;(c.state.taskPetChoices ??= {})[task.task_id] = receipt.pet_group
        return { rewards, dropIds: rewards.length ? [drop] : [] }
    }
    on('PlayableStart', (c, r) => {
        const row = config(r.u32),
            runs = (c.state.playableRuns ??= {})
        // A late Start can race the task's completion callback. Acknowledge the
        // already-finished run without re-opening its choice or resending all_sync.
        if (
            row.id === 60001 &&
            runs[row.id]?.status === 3 &&
            c.state.playableFinishes?.[row.id]?.map_id === runs[row.id].map_id
        )
            return {}
        ensure(
            world.playableObjects(c.state.world.map_id, row.id).length > 0 ||
                activeTaskPlayable(c.state, row.id) ||
                (row.parentID > 0 &&
                    runs[row.parentID]?.map_id === c.state.world.map_id &&
                    runs[row.parentID]?.status !== 3) ||
                currentAutoRunPlayableSources(tables, world, c.state, row.id).length > 0,
            'Playable is not in current map',
            ErrorCode.InvalidArgument,
        )
        const campaign = prepareCampaignPlayableStart(c.state, row.id)
        rememberResetOrigin(c.state, row.id)
        const previous = runs[row.id]
        const finished = c.state.playableFinishes?.[row.id]
        rememberRegionalPlayableFinish(c.tables, c.state, finished)
        if (previous?.map_id === c.state.world.map_id && previous.status !== 3) return {}
        if (finished?.map_id === c.state.world.map_id && row.canReset !== 1) {
            // The client never asks for a playable it knows is finished, so its
            // record is out of date and it has built the enemies again. Only a
            // full sync rebuilds the unit, and brings back an unopened chest.
            sync(c, { all_sync: true })
            return {}
        }
        requirePlayableEntryMount(c, row)
        const costs = parseRewards(row.cost, true).filter((cost) => cost.itemnum > 0)
        ensure(
            costs.every((cost) => [3, 10].includes(cost.itemtype)),
            'Unsupported playable entry cost',
            ErrorCode.GameConfig,
        )
        const bag = new Map()
        for (const cost of costs) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) ?? 0) + cost.itemnum)
            else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        if (bag.size) spend(c.state, bag, 0, c.now)
        if (costs.length) syncPlayer({ ...c, push: c.pushBefore })
        if (finished) {
            ;(c.state.playableScoreClaims ??= {})[row.id] = campaign
                ? Number(BigInt(c.state.playableScoreClaims[row.id] ?? 0) | BigInt(finished.reward_info ?? 0))
                : (finished.reward_info ?? 0)
            delete c.state.playableFinishes[row.id]
        }
        // Client simulator keeps children of the newly started parent, replaces other runs.
        if (!row.parentID)
            for (const [id, run] of Object.entries(runs))
                if (configs.get(run.play_id)?.parentID !== row.id) {
                    delete runs[id]
                    if (run.play_id !== row.id) restartPlayableEnemies(c.state, [run.play_id])
                }
        runs[row.id] = {
            play_id: row.id,
            map_id: c.state.world.map_id,
            finish_step: 0,
            sub_datas: [],
            status: 1,
            time: c.now,
            prior_reward_info:
                c.state.playableScoreClaims?.[row.id] ?? finished?.reward_info ?? previous?.prior_reward_info ?? 0,
        }
        bindCampaignPlayableStart(c.state, runs[row.id], campaign)
        // A fresh run rebuilds from step 0. Engaged enemies from the interrupted
        // attempt must not keep the previous activation scope or break values.
        restartPlayableEnemies(c.state, [row.id])
        sync(c, finished ? { del_finish_plays: [row.id] } : {})
        return {}
    })
    on('PlayableCancel', (c, r) => {
        config(r.playId)
        requireCampaignPlayableRun(c.state, r.playId, c.state.playableRuns?.[r.playId], { finishing: true })
        const runs = (c.state.playableRuns ??= {})
        const removed = new Set([r.playId])
        let changed = true
        while (changed) {
            changed = false
            for (const [id, run] of Object.entries(runs))
                if (!removed.has(Number(id)) && removed.has(configs.get(run.play_id)?.parentID)) {
                    removed.add(Number(id))
                    changed = true
                }
        }
        for (const id of removed) delete runs[id]
        restartPlayableEnemies(c.state, removed)
        revokePlayableHeroPreparation(tables, c.state, removed)
        sync(c)
        return {}
    })
    on('PlayableStep', (c, r) => {
        const row = config(r.playId),
            run = c.state.playableRuns?.[row.id]
        requireCampaignPlayableRun(c.state, row.id, run, { finishing: true })
        ensure(run && run.map_id === c.state.world.map_id, 'Playable is not running')
        if (run.status === 3 && c.state.playableFinishes?.[row.id]?.map_id === run.map_id) {
            const play = playableWire(run)
            return { play, pos: c.state.world.pos, rewards: { rewards: [] }, drop_id: [] }
        }
        let rewards = [],
            dropIds = [],
            changed = false
        if (r.is_step) {
            const step = r.finish_step ?? 0
            ensure(
                Number.isInteger(step) && step >= 0 && step >= run.finish_step && step <= stepLimit(row),
                'Invalid playable step',
            )
            const drop = stageRewards(row).get(step)
            if (row.id === 60001 && drop) {
                ensure(!run.selected_step || run.selected_step === step, 'Playable pet choice already made')
                ;({ rewards, dropIds } = selectPetChoice(c, row, run, step, drop))
                markStage(c.state, row, run.map_id, step)
            } else if (drop && !(BigInt(c.state.playableStageClaims?.[row.id]?.flag ?? 0) & (1n << BigInt(step)))) {
                ensure(
                    dropRowsFor(world.get('drop'), drop).length > 0,
                    `Unknown world drop ${drop} for playable ${row.id} stage ${step}`,
                    ErrorCode.GameConfig,
                )
                rewards = grantRewards(tables, c.state, world.drops(drop, c.randomInt))
                dropIds = [drop]
                markStage(c.state, row, run.map_id, step)
            }
            if (row.id === 60001 && step === row.stepMax) ensure(run.selected_step, 'Playable pet choice is missing')
            const status = step >= requiredStep(row) ? 2 : 1
            changed = run.finish_step !== step || run.status !== status || dropIds.length > 0
            run.finish_step = step
            run.status = status
        } else {
            const subs = r.sub_datas ?? []
            ensure(subs.length <= 256, 'Too many playable substeps')
            for (const sub of subs) {
                ensure(
                    Number.isInteger(sub.sub_id) && sub.sub_id >= 0 && sub.sub_id <= 0xffffffff,
                    'Invalid playable substep',
                )
                const existing = run.sub_datas.find((s) => s.sub_id === sub.sub_id)
                const next = { sub_id: sub.sub_id, finish_step: sub.finish_step ?? 0, complete: !!sub.complete }
                // PlayableObject state is a reversible enum, independent of the parent progress.
                ensure(
                    Number.isInteger(next.finish_step) && next.finish_step >= 0 && next.finish_step <= 0xffffffff,
                    'Invalid playable substep state',
                )
                if (existing) {
                    if (existing.finish_step !== next.finish_step || existing.complete !== next.complete) changed = true
                    Object.assign(existing, next)
                } else {
                    ensure(run.sub_datas.length < 256, 'Playable substep limit')
                    run.sub_datas.push(next)
                    changed = true
                }
            }
        }
        // SCPlayableStep only calls SetStep on the client; it does not set
        // stateComplete. Publish status2 through PlayableSync before Finish
        // removes the run, otherwise OnPlayableSync force-resets its objects.
        if (rewards.length) syncPlayer({ ...c, push: c.pushBefore })
        if (changed || run.status === 2) sync(c)
        const play = playableWire(run)
        return {
            play,
            pos: c.state.world.pos,
            rewards: {
                rewards: displayRewards(tables, rewards),
                ...(rewards.length ? { src: rewardSource(tables, 'playableStep') } : {}),
            },
            drop_id: dropIds,
        }
    })
    on('PlayableFinish', (c, r) => {
        const row = config(r.playId),
            run = c.state.playableRuns?.[row.id]
        const campaign = requireCampaignPlayableRun(c.state, row.id, run, { finishing: true })
        ensure(run && run.map_id === c.state.world.map_id, 'Playable is not running')
        const index = r.index ?? 0,
            score = r.score ?? 0
        ensure(
            Number.isInteger(index) && index >= 0 && Number.isInteger(score) && score >= 0,
            'Invalid playable finish',
        )
        const finished = (c.state.playableFinishes ??= {})
        if (campaign && finished[row.id])
            ensure(
                finished[row.id].campaign_instance_id === campaign.instance_id &&
                    finished[row.id].campaign_attempt_id === run.campaign_attempt_id,
                'Playable finish belongs to another campaign attempt',
                ErrorCode.InvalidLogic,
            )
        if (!finished[row.id]) {
            ensure(run.finish_step >= requiredStep(row) && run.status === 2, 'Playable has not completed its steps')
            if (row.id === 60001)
                ensure(run.selected_pet_group && run.selected_pet_guid, 'Playable pet choice is missing')
            finished[row.id] = {
                play_id: row.id,
                map_id: run.map_id,
                score,
                reward_info: run.prior_reward_info ?? 0,
                selected_pet_group: run.selected_pet_group,
                selected_pet_guid: run.selected_pet_guid,
                finished_at: c.now,
                ...(campaign
                    ? { campaign_instance_id: run.campaign_instance_id, campaign_attempt_id: run.campaign_attempt_id }
                    : {}),
            }
            recordPetPuzzlePlayableCompletion(c, row, finished[row.id], r.ext_context)
            recordPlayableCompletion(c.tables, c.state, row, finished[row.id])
            if (c.worldGridActive && autoFinishReward(row)) grantScore(c, row, finished[row.id])
        }
        run.status = 3
        acceptCampaignPlayableFinish(c.state, row.id, run, finished[row.id])
        sync(c)
        const exploration = observeRegionalPlayableExploration(c.tables, c.state, c.now)
        if (exploration) c.pushBefore('CSProtoWorldExplorationSync', exploration)
        if (campaign) settleStoryCampaignScene(c)
        return { playId: row.id, reward: { rewards: [] }, drop_id: [], pos: c.state.world.pos }
    })
    on('PlayableScoreReward', (c, r) => {
        const row = config(r.play_id),
            finish = c.state.playableFinishes?.[row.id]
        ensure(finish && finish.map_id === c.state.world.map_id, 'Playable reward is not available')
        return grantScore(c, row, finish, BigInt(r.reward_info ?? '0'))
    })
    function grantScore(c, row, finish, requested) {
        const claimed = BigInt(finish.reward_info ?? 0),
            dropIds = String(row.statusReward || '').split('|'),
            scores = String(row.playScore || '')
                .split('|')
                .filter(Boolean)
                .map(Number)
        const available = dropIds.reduce(
            (bits, token, index) =>
                token && Number(token) > 0 && (!scores.length || finish.score >= scores[index])
                    ? bits | (1n << BigInt(index + 1))
                    : bits,
            0n,
        )
        const mask = requested ?? available
        if (requested === undefined && !mask) return
        ensure(mask > 0n && mask < 1n << 32n && !(mask & 1n), 'Invalid playable reward mask')
        ensure((mask & ~available) === 0n, 'Playable reward tier not achieved')
        const fresh = mask & ~claimed,
            awarded = []
        for (let index = 0; index < dropIds.length; index++)
            if (fresh & (1n << BigInt(index + 1))) {
                const id = Number(dropIds[index])
                if (!emptyScoreRewards.has(row.id + ':' + id) || dropRowsFor(world.get('drop'), id).length)
                    awarded.push(id)
            }
        const rewards = awarded.length
            ? grantRewards(
                  tables,
                  c.state,
                  awarded.flatMap((id) => world.drops(id, c.randomInt)),
              )
            : []
        if (fresh) {
            finish.reward_info = Number(claimed | fresh)
            ;(c.state.playableScoreClaims ??= {})[row.id] = finish.reward_info
            // Finish publishes its own snapshot after the grant.
            if (requested !== undefined) sync(c)
        }
        const result = {
            play_id: row.id,
            rewards: {
                rewards: displayRewards(tables, rewards),
                ...(rewards.length ? { src: rewardSource(tables, 'playableScoreReward') } : {}),
            },
            drop_id: awarded,
        }
        // 1.0 presents the response itself. The grid client consumes 9412
        // and ORs the newly granted bits into its existing finish record.
        if (fresh && c.worldGridActive) c.push('CSProtoPlayableRewardNotify', { ...result, reward_info: String(fresh) })
        return result
    }
}
