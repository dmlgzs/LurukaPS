import { takePresentationReturn } from './presentation-return.js'

// A cold login has no client Scenario runtime. Recover only the orphaned
// presentation case proved by missing formation8, using the same saved return
// context as9811; this neither completes nor resets the cultivation run.
export function recoverOrphanCultPresentation(tables, state) {
    const map = state.world?.map_id
    if (
        tables.find('world_city', map)?.type !== 29 ||
        !tables.get('game_events_cul').some((row) => row.sceneID === map) ||
        state.cultTrial ||
        state.storyCampaign ||
        state.entrust?.run ||
        state.multiCampaign ||
        state.abyssRun
    )
        return false
    const manager = state.player.group_mgrs.find((row) => row.type === 8),
        group = Array.isArray(manager?.groups) ? manager.groups.find((row) => row.id === manager.cur_group) : null,
        heroes = new Set(
            [...state.player.heros_info.heros, ...(state.cultTrialPreparation?.heroes ?? [])].map((row) => row.guid),
        )
    if (
        group?.control &&
        group.control !== '0' &&
        heroes.has(group.control) &&
        Array.isArray(group.heros) &&
        group.heros.some((row) => row.hero_id === group.control)
    )
        return false
    const previous = { map_id: map, point_id: state.world.point_id },
        destination = takePresentationReturn(tables, state)
    Object.assign(state.world, destination)
    delete state.combat
    state.cultPresentationLoginRecovery = {
        version: 1,
        from: previous,
        to: { map_id: destination.map_id, point_id: destination.point_id },
    }
    return true
}
