import { ErrorCode } from './error-codes.js'
import { beginCampaignBattle, campaignReceiptMillis } from './solo-campaign-time.js'
import { ensure } from './handlers/common.js'
import { requireWorldInteractionRange } from './world-interaction-range.js'
import { currentWeeklyStoryPlan, currentMaterialBossStoryPlan } from './current-weekly-story.js'
import { crisisBlueprintPlan } from './crisis-blueprint-stages.js'
const caches = new WeakMap()
export function materialStoryPlan(tables, run) {
    if (run?.kind === 'crisis') {
        const scene = tables.find('dungeon_scene', run.map_id),
            crisis = tables.find('dungeon_crisiscrusade', run.entrust_id)
        ensure(scene && crisis?.dungeonId === run.dungeon_id, 'Crisis story route is unavailable', ErrorCode.GameConfig)
        return crisisBlueprintPlan(tables, scene, crisis).story
    }
    const weekly = run?.kind === 'weekly'
    if (run?.kind !== 'material' && !weekly) return null
    if (weekly) return currentWeeklyStoryPlan(tables, run)
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    const key = `${run.kind}:${run.entrust_id}:${run.dungeon_id}:${run.map_id}`
    if (!cache.has(key)) cache.set(key, currentMaterialBossStoryPlan(tables, run))
    return cache.get(key)
}

export function materialStoryPending(run) {
    const s = run?.materialStory
    return (
        !!s &&
        s.instance_id === run.instance_id &&
        s.map_id === run.map_id &&
        ['await_trigger', 'playing'].includes(s.phase)
    )
}
export function prepareMaterialStory(c) {
    const run = c.state.entrust?.run,
        plan = materialStoryPlan(c.tables, run)
    if (
        !plan ||
        run.status !== 2 ||
        run.map_id !== c.state.world.map_id ||
        (!plan.mid_run && run.battle_start_time) ||
        run.battle_complete
    )
        return false
    if (run.materialStory) return materialStoryPending(run)
    if (run.stage_index !== plan.marker_index) return false
    ensure(
        Number.isSafeInteger(run.instance_id) && run.instance_id > 0,
        'Invalid material story instance',
        ErrorCode.GameConfig,
    )
    run.materialStory = {
        ...plan,
        instance_id: run.instance_id,
        phase: 'await_trigger',
        player_id: c.id,
        participants: [c.id],
        prepared_at: c.now,
    }
    run.stage_index = plan.boss_index
    return true
}
export function beginMaterialStory(c, objectId) {
    const run = c.state.entrust?.run,
        plan = materialStoryPlan(c.tables, run)
    if (
        !plan ||
        plan.transition === 'automatic-after-two-waves' ||
        objectId !== plan.trigger_id ||
        run.map_id !== c.state.world.map_id
    )
        return false
    return startMaterialStory(c, plan, false)
}
export function beginAutomaticCrisisStory(c, completedIndex) {
    const run = c.state.entrust?.run
    if (run?.kind !== 'crisis' || run.materialStory || run.map_id !== c.state.world.map_id) return false
    const plan = materialStoryPlan(c.tables, run)
    if (plan.transition !== 'automatic-after-two-waves' || run.stage_index !== plan.boss_index) return false
    ensure(
        completedIndex === plan.predecessor_index,
        'Crisis boss transition has no completed wave',
        ErrorCode.InvalidLogic,
    )
    return startMaterialStory(c, plan, true)
}
function startMaterialStory(c, plan, automatic) {
    const run = c.state.entrust.run
    ensure(!c.state.sharedTeamRun, 'Shared intro requires its participant barrier', ErrorCode.FunctionClosed)
    if (run.materialStory?.phase === 'done' || (!plan.mid_run && run.battle_start_time)) return false
    ensure(run.status === 2, 'Material story run is not active', ErrorCode.InvalidLogic)
    ensure(run.loading_complete_at, 'Material scene has not finished loading', ErrorCode.InvalidLogic)
    ensure(
        typeof c.combatSessionId === 'string' && c.combatSessionId.length > 0,
        'Material story connection missing',
        ErrorCode.GameConfig,
    )
    ensure(
        ['x', 'y', 'z'].every((key) => Number.isInteger(c.state.world.pos?.[key])),
        'Saved player position is invalid',
        ErrorCode.GameConfig,
    )
    if (!automatic) {
        requireWorldInteractionRange(c, {
            position: plan.pos,
            baseCm: plan.range,
            hud: true,
            scope: 'material-story',
            targetId: plan.trigger_id,
            dungeonId: run.dungeon_id,
            message: 'Material story trigger is too far away',
        })
    }
    ensure(prepareMaterialStory(c), 'Material story is not at its configured entrance', ErrorCode.InvalidLogic)
    const story = run.materialStory
    ensure(Array.isArray(story.participants), 'Saved story participant list is invalid', ErrorCode.GameConfig)
    ensure(
        story.player_id === c.id && story.participants.length === 1 && story.participants[0] === c.id,
        'Only the local participant is supported',
        ErrorCode.FunctionClosed,
    )
    if (story.phase === 'playing') return false
    ensure(
        Number.isInteger(c.now) && c.now > 0 && c.now <= 0xffffffff,
        'Material story clock cannot encode',
        ErrorCode.GameConfig,
    )
    story.phase = 'playing'
    // Material and weekly intros share the nonzero-boss blueprint and
    // pausable solo scene modes. Mid-battle crisis stories keep their timer.
    if (!story.mid_run && ['weekly', 'material'].includes(run.kind)) {
        story.clock_origin_ms = campaignReceiptMillis(c)
        story.playback_started_ms = story.clock_origin_ms
    }
    story.started_at = c.now
    story.playback_started_at = c.now
    story.connection_key = c.combatSessionId
    c.state.world = { ...c.state.world, ...c.tables.position(c.tables.find('world_borthpos', story.point_id)) }
    return true
}
export function materialStoryStartPayload(story) {
    return { story_id: story.story_id, target_id: story.boss_id, start_time: story.playback_started_at }
}
export function replayMaterialStory(c) {
    const run = c.state.entrust?.run,
        s = run?.materialStory
    if (
        !materialStoryPending(run) ||
        s.phase !== 'playing' ||
        run.map_id !== c.state.world.map_id ||
        s.connection_key === c.combatSessionId
    )
        return false
    ensure(s.player_id === c.id, 'Material story participant mismatch', ErrorCode.InvalidLogic)
    ensure(
        Number.isInteger(c.now) && c.now > 0 && c.now <= 0xffffffff,
        'Material story clock cannot encode',
        ErrorCode.GameConfig,
    )
    // Local reconnect policy: replay this unfinished intro from its beginning.
    // Keep the original epoch and audit start; do not fast-forward hours offline.
    s.connection_key = c.combatSessionId
    s.playback_started_at = c.now
    if (s.clock_origin_ms !== undefined) s.playback_started_ms = campaignReceiptMillis(c)
    s.replays = (s.replays ?? 0) + 1
    c.push('SCProtoPlayerStoryStart', materialStoryStartPayload(s))
    return true
}
export function finishMaterialStory(c, r) {
    const run = c.state.entrust?.run,
        s = run?.materialStory
    ensure(run && s && run.map_id === c.state.world.map_id, 'No active material story run', ErrorCode.DungeonNotIn)
    ensure(
        s.instance_id === run.instance_id && s.map_id === run.map_id && s.player_id === c.id,
        'Material story instance mismatch',
        ErrorCode.InvalidLogic,
    )
    ensure(Array.isArray(s.participants), 'Saved story participant list is invalid', ErrorCode.GameConfig)
    ensure(
        s.participants.length === 1 && s.participants[0] === c.id,
        'Multiplayer story barriers are not supported',
        ErrorCode.FunctionClosed,
    )
    ensure(
        Number.isInteger(r.story_id) && r.story_id === s.story_id,
        'Story does not match this material intro',
        ErrorCode.InvalidArgument,
    )
    ensure([1, 2].includes(r.op), 'Unknown story stop operation', ErrorCode.InvalidArgument)
    ensure(r.op === 1, 'Story skip requires the separate voting protocol', ErrorCode.FunctionClosed)
    if (s.phase === 'done') return false
    ensure(
        s.phase === 'playing' && s.connection_key === c.combatSessionId,
        'Story is not playing on this connection',
        ErrorCode.InvalidLogic,
    )
    ensure(
        run.stage_index === s.boss_index && (s.mid_run ? !!run.battle_start_time : !run.battle_start_time),
        'Material story boss stage changed',
        ErrorCode.InvalidLogic,
    )
    ensure(
        Number.isInteger(c.now) && c.now > 0 && c.now <= 0xffffffff,
        'Material story clock cannot encode',
        ErrorCode.GameConfig,
    )
    finishOpeningTimeline(c, s)
    s.phase = 'done'
    s.finished_at = c.now
    if (!s.mid_run) beginCampaignBattle(c, run)
    return true
}
// A reconnect replays the intro but time spent disconnected is not a
// playback duration. A confirmed skip seals this field before END.
export function finishOpeningTimeline(c, story) {
    if (story.playback_started_ms === undefined || story.timeline_ms !== undefined) return false
    story.timeline_ms = Math.max(0, campaignReceiptMillis(c) - story.playback_started_ms)
    return true
}
export function applyMaterialStoryVisibility(run, row, record) {
    const s = run.materialStory
    if (!s || s.instance_id !== run.instance_id || s.map_id !== run.map_id) return false
    let active = record.active,
        complete = record.complete
    // StoryTempUnitProcess recreates inactive objects as temporary worldmapId0
    // units. Enemy groups need their real map sync component and identity.
    // Keep the cinematic target loaded; ownership/damage/time remain gated by END.
    if (row.id === s.boss_id && materialStoryPending(run)) active = run.stage_index === s.boss_index
    if (row.id === s.trigger_id) {
        active = s.phase === 'await_trigger'
        complete = s.phase !== 'await_trigger'
    }
    const changed = active !== record.active || complete !== record.complete
    if (changed) {
        record.active = active
        record.complete = complete
        record.state_data = { ...record.state_data, complete, step: complete ? 1 : 0 }
    }
    return changed
}
