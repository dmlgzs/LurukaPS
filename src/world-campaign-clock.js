import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { sceneModePayload } from './scene-mode.js'
import { acceptHeroFoodPause } from './hero-food.js'
import { reconcileHeroCooldownPause } from './hero-cooldowns.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0
function mode(tables, state) {
    const map = state.world.map_id
    const type = tables.find('world_city', map)?.type
    const story = readDraftField(state, 'storyCampaign')?.map_id === map
    if (state.sharedTeamRun || type !== (story ? 2 : 1)) return null
    if (
        readDraftField(state, 'entrust')?.run?.map_id === map ||
        ['cultTrial', 'abyssRun', 'multiCampaign'].some((field) => readDraftField(state, field)?.map_id === map)
    )
        return null
    const selected = sceneModePayload(tables, state)
    return selected ? tables.find('scene_mode', selected.mode) : null
}
function savedClock(state, nowMs) {
    const value = readDraftField(state, 'worldCampaignClock')
    const run = readDraftField(state, 'storyCampaign')
    const instance = run?.map_id === state.world.map_id ? (run.instance_id ?? run.start_time) : undefined
    // 9505 reuses the dungeon table ID across attempts. Only the local run
    // identity distinguishes a restart from loading the same attempt again.
    if (!value || value.story_instance !== instance || (instance === undefined && value.map_id !== state.world.map_id))
        return {
            version: 1,
            map_id: state.world.map_id,
            paused_ms: 0,
            ...(instance !== undefined ? { story_instance: instance } : {}),
        }
    ensure(
        value.version === 1 &&
            uint(value.paused_ms) &&
            value.paused_ms <= nowMs &&
            (value.paused_at_ms === undefined || (uint(value.paused_at_ms) && value.paused_at_ms <= nowMs)) &&
            (value.last_report === undefined ||
                (typeof value.last_report === 'string' &&
                    /^(0|[1-9]\d*)$/.test(value.last_report) &&
                    BigInt(value.last_report) <= 0xffffffffffffffffn)),
        'World campaign clock is malformed',
        ErrorCode.GameConfig,
    )
    return value.map_id === state.world.map_id ? value : { ...value, map_id: state.world.map_id }
}

// BasePlayTimer0602a447 always reads "campaign", even in the ordinary world.
// A fresh world scope uses a wall-time epoch; do not inherit a finished dungeon's
// frozen/room-relative clock. Actual local pauses are reconciled below.
export function worldCampaignClockSnapshot(tables, state, now, nowMs = now * 1000) {
    const selected = mode(tables, state)
    if (!selected) return null
    ensure(
        uint(nowMs) && [0, 1].includes(selected.isTimeStop),
        'World clock anchor or mode is malformed',
        ErrorCode.GameConfig,
    )
    const clock = savedClock(state, nowMs),
        paused = selected.isTimeStop === 1 && clock.paused_at_ms !== undefined,
        total = clock.paused_ms + (paused ? nowMs - clock.paused_at_ms : 0)
    ensure(uint(total) && total <= nowMs, 'World pause total is malformed', ErrorCode.GameConfig)
    return {
        name: 'campaign',
        sync_time_ms: String(nowMs),
        now_ms: String(nowMs - total),
        paused,
        total_paused_ms: String(total),
    }
}

// Loading, cutscenes and terminal clocks can also report paused=true.
// Only resume a player's actual pause when the surviving scene owns it.
export function retainedScenePause(state) {
    if (!state.world.pause?.operate || state.sharedTeamRun) return false
    const map = state.world.map_id
    const run = state.entrust?.run
    if (run?.map_id === map) return run.campaign_pause_at_ms !== undefined
    if (state.abyssRun?.map_id === map) return state.abyssRun.clock_paused_at !== undefined
    if (state.cultTrial?.map_id === map) return state.cultTrial.clock_paused_at_ms !== undefined
    const duel = state.combat?.npcDuel
    if (duel?.map_id === map) return !!duel.pause
    const clock = state.worldCampaignClock
    const story = state.storyCampaign
    const instance = story?.map_id === map ? (story.instance_id ?? story.start_time) : undefined
    return clock?.map_id === map && clock.story_instance === instance && clock.paused_at_ms !== undefined
}

// A 10786 belongs to the scene/attempt that accepted it. The destination
// owns its own clock, including intro and settlement holds independent of 10786.
export function retireScenePause(c) {
    const { state } = c
    if (!state.world.pause && !state.heroFoodPause?.paused) return
    delete state.world.pause
    if (state.heroFoodPause?.paused) {
        if (state.heroFood) acceptHeroFoodPause(c)
        delete state.heroFoodPause
    }
    if (state.combat?.heroCooldowns?.paused_at_ms !== undefined) reconcileHeroCooldownPause(c)
}

export function publishWorldCampaignClock(c) {
    const nowMs = c.arena_now_ms ?? c.now * 1000,
        snapshot = worldCampaignClockSnapshot(c.tables, c.state, c.now, nowMs)
    if (!snapshot) {
        // Entering another scene retires only this idle-world scope. Specialized
        // campaign/arena/abyss clocks and their result records remain authoritative.
        delete c.state.worldCampaignClock
        return false
    }
    const next = savedClock(c.state, nowMs)
    if (c.state.worldCampaignClock?.story_instance !== next.story_instance) retireScenePause(c)
    c.state.worldCampaignClock = { ...next }
    c.push('SCProtoPausableClockSync', snapshot)
    return true
}

// Keep the terminal wall time for receipts. The result UI consumes seconds
// on the same paused timeline as 9205, frozen before leaving the scene.
export function finishStoryClock(c, run) {
    if (run.end_time) return
    const clock = worldCampaignClockSnapshot(c.tables, c.state, c.now, c.arena_now_ms)
    run.end_time = c.now
    if (clock && run.wave_start_ms) run.wave_end_ms = Number(clock.now_ms)
    if (clock && run.start_time) run.clock_end_time = Math.max(run.start_time, Math.floor(Number(clock.now_ms) / 1000))
}
export function updateWorldCampaignPause(c, request) {
    const selected = mode(c.tables, c.state)
    if (!selected) return false
    const nowMs = c.arena_now_ms ?? c.now * 1000,
        stamp = String(request.game_time ?? '0')
    ensure(uint(nowMs), 'World pause anchor is malformed', ErrorCode.GameConfig)
    ensure(
        /^(0|[1-9]\d*)$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Invalid world pause timestamp',
        ErrorCode.InvalidArgument,
    )
    const clock = { ...savedClock(c.state, nowMs) },
        wasPaused = clock.paused_at_ms !== undefined
    if (
        stamp !== '0' &&
        clock.last_report !== undefined &&
        (BigInt(stamp) < BigInt(clock.last_report) || (stamp === clock.last_report && !!request.operate !== wasPaused))
    ) {
        publishWorldCampaignClock(c)
        return true
    }
    if (selected.isTimeStop === 1) {
        if (request.operate) clock.paused_at_ms ??= nowMs
        else if (clock.paused_at_ms !== undefined) {
            clock.paused_ms += nowMs - clock.paused_at_ms
            delete clock.paused_at_ms
        }
    }
    if (stamp !== '0') clock.last_report = stamp
    c.state.worldCampaignClock = clock
    c.state.world.pause = { operate: !!request.operate, game_time: stamp, updated_at: c.now }
    publishWorldCampaignClock(c)
    return true
}
