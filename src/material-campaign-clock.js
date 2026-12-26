import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './dirty-rows.js'
import { sceneModePayload } from './scene-mode.js'
import { currentTimeoutDeadline } from './current-dungeon-failure.js'
import timeoutPolicy from '../configs/solo-dungeon-timeout-policy.json' with { type: 'json' }

// Single-scene commissions and repeat events (scene_mode 28) also
// consume the campaign mirror via BasePlayTimer.get_nowClockMS.
const singleScene = (kind) => kind === undefined || kind === 'entrust' || kind === 'repeat'
const supportsPause = (kind) => singleScene(kind) || kind === 'material' || kind === 'weekly'
const limits = new WeakMap()

// Cached per actual table row. A 2901 inside an unresolved conjunction
// does not by itself prove that the dungeon failed.
export function soloTimeoutDue(tables, state, nowMs) {
    const run = readDraftField(state, 'entrust')?.run
    if (
        !run ||
        run.status !== 2 ||
        !supportsPause(run.kind) ||
        !run.battle_start_time ||
        run.battle_complete ||
        run.end_time ||
        run.map_id !== state.world.map_id ||
        state.sharedTeamRun ||
        state.abyssRun ||
        state.cultTrial ||
        state.storyCampaign ||
        state.combat?.npcDuel
    )
        return
    const dungeon = tables.find('dungeon', run.dungeon_id)
    if (!dungeon) return
    let entry = limits.get(dungeon)
    if (!entry || entry.expression !== dungeon.failCondition) {
        ensure(
            timeoutPolicy.cutoff === 'server-receipt-at-or-after-deadline',
            'Invalid solo timeout policy',
            ErrorCode.GameConfig,
        )
        entry = { expression: dungeon.failCondition, seconds: currentTimeoutDeadline(tables, dungeon, 0) }
        limits.set(dungeon, entry)
    }
    if (!entry.seconds) return
    const deadline = (run.battle_start_time + entry.seconds) * 1000 + (run.campaign_paused_ms ?? 0)
    if (nowMs < deadline) return
    const pausedAt =
        run.campaign_pause_at_ms ??
        (state.world.pause?.operate ? (state.world.pause.updated_at ?? 0) * 1000 : undefined)
    if (pausedAt !== undefined && pausedAt < deadline) return
    return deadline
}

export function expireSoloCampaign(tables, state, nowMs) {
    const deadline = soloTimeoutDue(tables, state, nowMs)
    if (!deadline) return false
    const run = state.entrust.run
    run.status = 4
    run.campaign_timeout_at_ms = deadline
    run.end_time = Math.floor(deadline / 1000)
    return true
}

// No relative or default clock is assigned to unrelated dungeon families.
export function materialCampaignPausedMs(run, atMs, pausedAt = run.campaign_pause_at_ms) {
    return (
        (run.campaign_paused_ms ?? 0) +
        (pausedAt === undefined
            ? 0
            : Math.max(0, atMs - Math.max(pausedAt, (run.battle_start_time ?? run.start_time ?? 0) * 1000)))
    )
}

// One elapsed-time domain for the current result, star checks and saved
// victory. Keep real completion timestamps and already saved records intact.
export function campaignEndMillis(run) {
    if (!run.end_time) return 0
    const end = run.campaign_timeout_at_ms ?? run.end_time * 1000
    return supportsPause(run.kind) ? end - materialCampaignPausedMs(run, end) : end
}
export function campaignElapsedMillis(run) {
    if (!run.end_time || !run.battle_start_time) return 0
    return Math.max(0, campaignEndMillis(run) - run.battle_start_time * 1000)
}

export function materialCampaignClockSnapshot(tables, state, now, nowMs = now * 1000) {
    const run = state.entrust?.run
    if (
        !run ||
        (!supportsPause(run.kind) && run.kind !== 'crisis') ||
        ![2, 3, 4].includes(run.status) ||
        run.map_id !== state.world.map_id ||
        state.sharedTeamRun ||
        state.abyssRun ||
        state.cultTrial ||
        state.storyCampaign ||
        state.combat?.npcDuel
    )
        return null
    const city = tables.find('world_city', run.map_id)
    ensure(city, 'Material campaign clock scene is unavailable', ErrorCode.GameConfig)
    if (city.type !== (singleScene(run.kind) ? 2 : 12)) return null
    const payload = sceneModePayload(tables, state)
    if (!payload) return null // Existing resolver records the unresolved model.
    const mode = tables.find('scene_mode', payload.mode)
    ensure(
        mode?.sceneTypeId === city.type && [0, 1].includes(mode.isTimeStop),
        'Material campaign clock mode is inconsistent',
        ErrorCode.GameConfig,
    )
    ensure(
        mode.isTimeStop === 0 || supportsPause(run.kind),
        'Pausable dungeon clock is not implemented',
        ErrorCode.FunctionClosed,
    )
    ensure(Number.isSafeInteger(nowMs) && nowMs >= 0, 'Invalid material campaign clock anchor', ErrorCode.GameConfig)
    const pausable = mode.isTimeStop === 1,
        stopped = pausable && !!run.end_time,
        atMs = stopped ? (run.campaign_timeout_at_ms ?? run.end_time * 1000) : nowMs,
        pausedAt =
            run.campaign_pause_at_ms ??
            (state.world.pause?.operate
                ? Number.isSafeInteger(state.world.pause.updated_at)
                    ? state.world.pause.updated_at * 1000
                    : atMs
                : undefined),
        pausedMs = pausable ? materialCampaignPausedMs(run, atMs, pausedAt) : 0
    ensure(
        Number.isSafeInteger(pausedMs) && pausedMs >= 0 && pausedMs <= atMs,
        'Invalid material campaign pause accounting',
        ErrorCode.GameConfig,
    )
    return {
        name: 'campaign',
        now_ms: String(atMs - pausedMs),
        sync_time_ms: String(nowMs),
        paused: pausable && (stopped || !!state.world.pause?.operate),
        total_paused_ms: String(pausedMs),
    }
}
export function publishMaterialCampaignClock(c) {
    const value = materialCampaignClockSnapshot(c.tables, c.state, c.now, c.arena_now_ms)
    if (value) c.pushBefore('SCProtoPausableClockSync', value)
}

export function updateMaterialCampaignPause(c, request) {
    const saved = readDraftField(c.state, 'entrust')?.run
    if (!saved || !supportsPause(saved.kind) || c.state.sharedTeamRun || saved.map_id !== c.state.world.map_id)
        return false
    const mode = sceneModePayload(c.tables, c.state)
    if (!mode || c.tables.find('scene_mode', mode.mode).isTimeStop !== 1) return false
    const stamp = String(request.game_time ?? '0'),
        previous = String(c.state.world.pause?.game_time ?? '0')
    ensure(
        /^(0|[1-9][0-9]*)$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Invalid material pause timestamp',
        ErrorCode.InvalidArgument,
    )
    ensure(
        /^(0|[1-9][0-9]*)$/.test(previous) && BigInt(previous) <= 0xffffffffffffffffn,
        'Invalid saved pause timestamp',
        ErrorCode.GameConfig,
    )
    if (
        stamp !== '0' &&
        (BigInt(stamp) < BigInt(previous) ||
            (stamp === previous && !!request.operate !== !!c.state.world.pause?.operate))
    ) {
        publishMaterialCampaignClock(c)
        return true
    }
    const nowMs = c.arena_now_ms ?? c.now * 1000,
        { run } = c.state.entrust
    if (request.operate) run.campaign_pause_at_ms ??= nowMs
    else {
        const pausedAt =
            run.campaign_pause_at_ms ??
            (c.state.world.pause?.operate ? c.state.world.pause.updated_at * 1000 : undefined)
        if (run.battle_start_time && pausedAt !== undefined)
            run.campaign_paused_ms = materialCampaignPausedMs(run, run.end_time ? run.end_time * 1000 : nowMs, pausedAt)
        if (pausedAt !== undefined && run.corpse_cleanup)
            run.corpse_cleanup = Object.fromEntries(
                Object.entries(run.corpse_cleanup).map(([id, corpse]) => [
                    id,
                    {
                        ...corpse,
                        at_ms: corpse.at_ms > pausedAt ? corpse.at_ms + Math.max(0, nowMs - pausedAt) : corpse.at_ms,
                    },
                ]),
            )
        delete run.campaign_pause_at_ms
    }
    c.state.world.pause = { operate: !!request.operate, game_time: stamp, updated_at: c.now }
    publishMaterialCampaignClock(c)
    return true
}
