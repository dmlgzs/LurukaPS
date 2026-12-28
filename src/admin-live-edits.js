import { playerIsInBattle } from './player-battle-state.js'

// These are administrative editing restrictions, not official gameplay rules.
// Normal progression keeps its own protocol and scene-specific validation.
export function liveAttributeEditReason(gm, state, label = '属性') {
    const id = state.player.basic_info.id
    if (gm.game.teamV2.roomFor(id) || gm.game.legacyMatchTeams.roomFor(id) || state.sharedTeamRun)
        return `请先退出组队，再在线修改${label}`
    if (state.multiCampaign || state.storyCampaign || state.entrust?.run || state.cultTrial || state.abyssRun)
        return `请先返回普通世界，再在线修改${label}`
    if (playerIsInBattle(state)) return `请先脱离战斗，再在线修改${label}`
    return ''
}

// What the message calls each kind; undefined kinds use the default wording.
const labels = {
    limits: '次数',
    activities: '活动进度',
    technology: '家园科技',
    progress: '进度',
    dungeons: '副本进度',
}
export function liveKindReason(gm, state, kind) {
    return kind === 'gacha' ? '' : liveAttributeEditReason(gm, state, labels[kind])
}

export function liveAssetFieldReason(gm, state, kind, row, field) {
    if (
        kind === 'items' ||
        kind === 'gacha' ||
        (kind === 'pets' && field === 'name') ||
        (kind !== 'heroes' && field === 'locked')
    )
        return ''
    const reason = liveKindReason(gm, state, kind)
    if (reason) return reason
    if (kind !== 'pets') return ''
    if (
        row.work_status ||
        row.work_build ||
        row.capacity_id ||
        row.station_lock ||
        row.show_build_guid ||
        row.tour_state
    )
        return '请先解除奇波的工作、驻扎、展示或巡游状态，再修改属性'
    if (String(state.world.mount ?? '0') === String(row.guid)) return '请先下骑，再修改该奇波属性'
    if (['special', 'colorful'].includes(field) && row.hero_id && row.hero_id !== '0')
        return '请先解除携带，再修改该奇波外观'
    return ''
}
