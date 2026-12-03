import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { sceneModePayload } from './scene-mode.js'

// MultiplePlayingData0602bf60/69 consumes MultiCampaignInfo.startTime in ms;
// current solo material/weekly/crisis producers send epoch milliseconds.
// No relative or default clock is assigned to unrelated dungeon families.
export function materialCampaignClockSnapshot(tables, state, now) {
    const run = state.entrust?.run
    if (
        !run ||
        !['material', 'weekly', 'crisis'].includes(run.kind) ||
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
    if (city.type !== 12) return null
    const payload = sceneModePayload(tables, state, { multiplayer: true })
    if (!payload) return null // Existing resolver records the unresolved model.
    const mode = tables.find('scene_mode', payload.mode)
    ensure(
        mode?.isMultiPlay === 1 && mode.sceneTypeId === 12,
        'Material campaign clock mode is inconsistent',
        ErrorCode.GameConfig,
    )
    ensure(mode.isTimeStop === 0, 'Pausable material campaign clock model is not implemented', ErrorCode.FunctionClosed)
    ensure(
        Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(now * 1000),
        'Invalid material campaign clock anchor',
        ErrorCode.GameConfig,
    )
    return {
        name: 'campaign',
        now_ms: String(now * 1000),
        sync_time_ms: String(now * 1000),
        paused: false,
        total_paused_ms: '0',
    }
}
export function publishMaterialCampaignClock(c) {
    const value = materialCampaignClockSnapshot(c.tables, c.state, c.now)
    if (value) c.pushBefore('SCProtoPausableClockSync', value)
}
