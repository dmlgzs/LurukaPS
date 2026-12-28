import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Only the explicitly configured local campaign mode opts into this ledger.
// Wire requests have no attempt nonce: serial Start -> Step -> Finish is the
// boundary. A delayed old Finish cannot be authenticated across a new valid Step.
export function campaignPlayableContext(state, playId, { finishing = false } = {}) {
    const campaign = state.storyCampaign
    if (!campaign?.local_playable_condition) return null
    ensure(
        campaign.map_id === state.world.map_id && (campaign.status === 2 || (finishing && campaign.status === 3)),
        'Campaign playable is not active in this scene',
        ErrorCode.EntrustMapInvalid,
    )
    ensure(
        Number.isSafeInteger(campaign.instance_id) && campaign.instance_id > 0,
        'Campaign playable instance is missing; quit and re-enter',
        ErrorCode.InvalidLogic,
    )
    ensure(campaign.playable_ids?.includes(playId), 'Playable does not belong to this campaign', ErrorCode.ParamError)
    return campaign
}

function preserveClaims(state, id, finish) {
    if (finish?.reward_info !== undefined)
        (state.playableScoreClaims ??= {})[id] = Number(
            BigInt(state.playableScoreClaims?.[id] ?? 0) | BigInt(finish.reward_info),
        )
}

// A new task/campaign attempt replays its ephemeral playable state. Reward
// claims are permanent facts and must survive removing the previous finish.
export function resetPlayableEntries(state, ids) {
    for (const id of ids) {
        preserveClaims(state, id, state.playableFinishes?.[id])
        if (state.playableRuns) delete state.playableRuns[id]
        if (state.playableFinishes) delete state.playableFinishes[id]
    }
}

export function prepareCampaignPlayableStart(state, playId) {
    const campaign = campaignPlayableContext(state, playId)
    if (!campaign) return null
    const run = state.playableRuns?.[playId],
        finish = state.playableFinishes?.[playId]
    ensure(
        !run ||
            run.campaign_instance_id !== campaign.instance_id ||
            (Number.isSafeInteger(run.campaign_attempt_id) && run.campaign_attempt_id > 0),
        'Campaign playable attempt is damaged; quit and re-enter',
        ErrorCode.InvalidLogic,
    )
    // A legacy run without an epoch is never upgraded into authenticated success.
    if (run && run.campaign_instance_id !== campaign.instance_id) delete state.playableRuns[playId]
    if (finish && finish.campaign_instance_id !== campaign.instance_id) {
        preserveClaims(state, playId, finish)
        delete state.playableFinishes[playId]
    }
    return campaign
}

export function bindCampaignPlayableStart(state, run, campaign) {
    if (!campaign) return
    const previous = campaign.next_playable_attempt ?? 0
    ensure(
        Number.isSafeInteger(previous) && previous >= 0 && previous < Number.MAX_SAFE_INTEGER,
        'Campaign playable attempt counter is damaged or exhausted',
        ErrorCode.GameConfig,
    )
    campaign.next_playable_attempt = previous + 1
    run.campaign_instance_id = campaign.instance_id
    run.campaign_attempt_id = campaign.next_playable_attempt
}

export function requireCampaignPlayableRun(state, playId, run, options) {
    const campaign = campaignPlayableContext(state, playId, options)
    if (!campaign) return null
    ensure(
        run?.campaign_instance_id === campaign.instance_id &&
            Number.isSafeInteger(run.campaign_attempt_id) &&
            run.campaign_attempt_id > 0,
        'Playable run is not from the current campaign instance',
        ErrorCode.InvalidLogic,
    )
    return campaign
}

export function acceptCampaignPlayableFinish(state, playId, run, finish) {
    const campaign = requireCampaignPlayableRun(state, playId, run, { finishing: true })
    if (!campaign) return false
    ensure(
        finish?.campaign_instance_id === campaign.instance_id && finish.campaign_attempt_id === run.campaign_attempt_id,
        'Playable finish is not from the current attempt',
        ErrorCode.InvalidLogic,
    )
    const receipts = (campaign.playable_successes ??= {})
    const scored = campaign.local_playable_condition[0] === 80101
    if (scored)
        ensure(
            Number.isSafeInteger(finish.score) && finish.score >= 0 && finish.score <= 0xffffffff,
            'Campaign playable score is malformed',
            ErrorCode.GameConfig,
        )
    const prior = receipts[playId]
    if (prior) {
        ensure(
            prior.instance_id === campaign.instance_id && prior.map_id === run.map_id && prior.play_id === playId,
            'Campaign playable receipt belongs to another instance',
            ErrorCode.GameConfig,
        )
        if (!scored) return false
        ensure(
            Number.isSafeInteger(prior.score) && prior.score >= 0 && prior.score <= 0xffffffff,
            'Campaign playable score receipt is malformed',
            ErrorCode.GameConfig,
        )
        if (prior.score >= finish.score) return false
    }
    receipts[playId] = {
        instance_id: campaign.instance_id,
        attempt_id: run.campaign_attempt_id,
        map_id: run.map_id,
        play_id: playId,
        ...(scored ? { score: finish.score } : {}),
    }
    return true
}

export function clearCampaignPlayables(state, campaign) {
    if (!campaign?.local_playable_condition) return false
    for (const id of campaign.playable_ids ?? []) {
        const run = state.playableRuns?.[id],
            finish = state.playableFinishes?.[id]
        if (run?.campaign_instance_id === campaign.instance_id) delete state.playableRuns[id]
        if (finish?.campaign_instance_id === campaign.instance_id) {
            preserveClaims(state, id, finish)
            delete state.playableFinishes[id]
        }
    }
    return true
}

export function resetCampaignPlayableEntry(state, campaign) {
    if (!campaign?.local_playable_condition) return
    resetPlayableEntries(state, campaign.playable_ids ?? [])
}

export function playableWire(run) {
    const {
        map_id,
        selected_step,
        selected_pet_group,
        selected_pet_guid,
        rewarded_steps,
        prior_reward_info,
        campaign_instance_id,
        campaign_attempt_id,
        ...wire
    } = run
    return wire
}
