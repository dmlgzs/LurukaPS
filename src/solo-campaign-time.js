// Single-scene commissions and repeat events (scene_mode 28) also
// consume the campaign mirror via BasePlayTimer.get_nowClockMS.
export const singleScene = (kind) => kind === undefined || ['entrust', 'repeat', 'jiyi'].includes(kind)
export const supportsPause = (kind) => singleScene(kind) || kind === 'material' || kind === 'weekly'

// Keep seconds for account history, 9505 and chest windows. Use the same
// server arrival timestamp as the 10705 timeout check for battle elapsed time.
// No client timestamps or fabricated fractions for existing saves.
export function campaignReceiptMillis(c) {
    return c.receivedAtMs ?? c.arena_now_ms ?? c.now * 1000
}
export function beginCampaignBattle(c, run) {
    if (run.battle_start_time) return
    run.battle_start_time = c.now
    run.real_start_time ??= c.now
    if (!c.state.sharedTeamRun) run.battle_start_ms = campaignReceiptMillis(c)
}
export function finishCampaignBattle(c, run) {
    if (run.end_time) return
    run.end_time = c.now
    if (!c.state.sharedTeamRun && !c.sharedBattle) run.battle_end_ms = campaignReceiptMillis(c)
}
export function campaignStartMillis(run) {
    return run.battle_start_ms ?? (run.battle_start_time ?? 0) * 1000
}
// 9513 keeps the intro epoch. 9205 freezes it until actual battle start.
// The client can request a skip earlier than the final 11271 callback.
export function campaignEpochMillis(run) {
    return run.materialStory?.clock_origin_ms ?? campaignStartMillis(run)
}
export function openingPauseMillis(run, atMs) {
    const origin = run.materialStory?.clock_origin_ms
    if (origin === undefined) return 0
    return Math.max(0, (run.battle_start_time ? campaignStartMillis(run) : atMs) - origin)
}
export function campaignFinishMillis(run) {
    return run.campaign_timeout_at_ms ?? run.battle_end_ms ?? run.end_time * 1000
}

// No relative or default clock is assigned to unrelated dungeon families.
export function materialCampaignPausedMs(run, atMs, pausedAt = run.campaign_pause_at_ms) {
    const total = run.campaign_paused_ms ?? 0
    if (pausedAt === undefined) return total
    const start = run.battle_start_time ? campaignStartMillis(run) : (run.start_time ?? 0) * 1000
    return total + Math.max(0, atMs - Math.max(pausedAt, start))
}

// One elapsed-time domain for the current result, star checks and saved
// victory. Keep real completion timestamps and already saved records intact.
export function campaignEndMillis(run) {
    if (!run.end_time) return 0
    const end = campaignFinishMillis(run)
    return supportsPause(run.kind) ? end - materialCampaignPausedMs(run, end) - openingPauseMillis(run, end) : end
}
export function campaignElapsedMillis(run) {
    if (!run.end_time || !run.battle_start_time) return 0
    return Math.max(0, campaignEndMillis(run) - campaignEpochMillis(run))
}
