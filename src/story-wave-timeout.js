import policy from '../configs/solo-dungeon-timeout-policy.json' with { type: 'json' }
import { soloTimeLimitSeconds } from './current-dungeon-failure.js'
import { readDraftField } from './dirty-rows.js'
import { worldView } from './world-object-draft.js'
import { worldCampaignClockSnapshot } from './world-campaign-clock.js'

// Only a real interaction advancing into the first active combat group can
// arm this timer. Loading and replaying a saved stage provide no start time.
export function startStoryWaves(c, run, plan) {
    if (
        policy.storyWaves?.start !== 'investigation-activates-first-wave' ||
        run.wave_deadline_ms ||
        !run.victory_stage_count ||
        run.scenes.length !== 1 ||
        run.stage_index !== 1 ||
        !plan[0]?.length ||
        !plan[1]?.length
    )
        return
    const type = (row) => c.tables.find('world_spawner', row.spawnerId)?.objectType
    if (
        !plan[0].every((row) => type(row) === 13) ||
        !plan[1].every((row) => type(row) === 50) ||
        !worldView(c.state)?.[run.map_id + ':' + plan[1][0].id]?.active
    )
        return
    const seconds = soloTimeLimitSeconds(c.tables, c.tables.find('dungeon', run.dungeon_id))
    if (!seconds) return
    const clock = worldCampaignClockSnapshot(c.tables, c.state, c.now, c.receivedAtMs ?? c.arena_now_ms)
    if (!clock) return
    run.wave_start_ms = Number(clock.now_ms)
    run.wave_deadline_ms = run.wave_start_ms + seconds * 1000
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
    if (atMs >= deadline && !(clock.paused_at_ms < deadline)) return deadline
}

export function expireStoryWaves(state, atMs) {
    const deadline = storyWaveTimeoutDue(state, atMs)
    if (!deadline) return false
    const run = state.storyCampaign
    run.status = 4
    run.end_time = Math.floor(deadline / 1000)
    run.clock_end_time = Math.floor(run.wave_deadline_ms / 1000)
    run.wave_timeout_at_ms = deadline
    return true
}
