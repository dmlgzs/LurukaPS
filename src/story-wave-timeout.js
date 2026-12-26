import policy from '../configs/solo-dungeon-timeout-policy.json' with { type: 'json' }
import { soloTimeLimitSeconds } from './current-dungeon-failure.js'
import { readDraftField } from './dirty-rows.js'
import { worldView } from './world-object-draft.js'
import { worldCampaignClockSnapshot } from './world-campaign-clock.js'

// Identify the timer from the declared investigation and combat phases.
// Do not assume that every campaign containing a 2901 has this lifecycle.
export function storyWaveLimit(tables, run, plan) {
    if (
        policy.storyWaves?.start !== 'investigation-activates-first-wave' ||
        !run.victory_stage_count ||
        run.scenes.length !== 1 ||
        !plan[0]?.length ||
        !plan[1]?.length
    )
        return
    const type = (row) => tables.find('world_spawner', row.spawnerId)?.objectType
    if (!plan[0].every((row) => type(row) === 13) || !plan[1].every((row) => type(row) === 50)) return
    return soloTimeLimitSeconds(tables, tables.find('dungeon', run.dungeon_id))
}

// Only a real interaction advancing into the first active combat group can
// arm this timer. Loading and replaying a saved stage provide no start time.
export function startStoryWaves(c, run, plan) {
    if (
        run.wave_deadline_ms ||
        run.stage_index !== 1 ||
        !plan[1]?.length ||
        !worldView(c.state)?.[run.map_id + ':' + plan[1][0].id]?.active
    )
        return
    const seconds = run.wave_limit_seconds ?? storyWaveLimit(c.tables, run, plan)
    if (!seconds) return
    const clock = worldCampaignClockSnapshot(c.tables, c.state, c.now, c.receivedAtMs ?? c.arena_now_ms)
    if (!clock) return
    run.wave_start_ms = Number(clock.now_ms)
    run.wave_deadline_ms = run.wave_start_ms + seconds * 1000
}

export function storyWaveElapsed(state, run, nowMs) {
    if (!run.wave_start_ms) return 0
    const clock = readDraftField(state, 'worldCampaignClock')
    const at = clock?.paused_at_ms ?? nowMs
    const current = run.wave_end_ms ?? at - (clock?.paused_ms ?? 0)
    if (!Number.isFinite(current)) return 0
    return Math.max(0, Math.floor((Math.min(current, run.wave_deadline_ms) - run.wave_start_ms) / 1000))
}

// Deadline lives on the 9205 timeline. Convert it back to wall time using
// only this attempt's accumulated pauses, including a currently open pause.
export function storyWaveTimeoutDue(state, atMs) {
    const run = readDraftField(state, 'storyCampaign')
    if (
        !run?.wave_deadline_ms ||
        run.status !== 2 ||
        run.end_time ||
        run.map_id !== state.world.map_id ||
        state.sharedTeamRun
    )
        return
    const clock = readDraftField(state, 'worldCampaignClock')
    if (clock?.story_instance !== run.instance_id || clock?.map_id !== run.map_id) return
    const deadline = run.wave_deadline_ms + clock.paused_ms
    if (atMs >= deadline && (clock.paused_at_ms === undefined || clock.paused_at_ms >= deadline)) return deadline
}

export function expireStoryWaves(state, atMs) {
    const deadline = storyWaveTimeoutDue(state, atMs)
    if (!deadline) return false
    const run = state.storyCampaign
    run.status = 4
    run.end_time = Math.floor(deadline / 1000)
    run.clock_end_time = Math.floor(run.wave_deadline_ms / 1000)
    run.wave_end_ms = run.wave_deadline_ms
    run.wave_timeout_at_ms = deadline
    return true
}
