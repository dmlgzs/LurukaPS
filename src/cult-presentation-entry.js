import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function armCultPresentation(c, row, entry, g) {
    const map = c.activityCatalog.growup.config(row.systemId).sceneID
    ensure(
        c.tables.find('world_city', map)?.type === 29,
        'Cultivation presentation scene is unavailable',
        ErrorCode.GameConfig,
    )
    entry.growupRuntime ??= {}
    entry.growupRuntime.presentationEntry = { version: 1, run_guid: g.guid, map_id: map }
}

// Current NewScenario sends10437, then9100 with the configured presentation
// map and point0. These scenes are not ordinary world spawn-point transfers.
export function cultPresentationEntry(c, request) {
    if (!request.map_id || request.point_id > 0) return null
    if (c.tables.find('world_city', request.map_id)?.type !== 29) return null
    const catalog = c.activityCatalog,
        config = c.tables.get('game_events_cul').find((row) => row.sceneID === request.map_id),
        row = config && catalog.rows.find((row) => row.type === 60 && row.systemId === config.Id)
    if (!row || c.tables.get('world_borthpos').some((point) => point.cityId === request.map_id)) return null
    const trial = c.state.cultTrial
    if (trial) {
        ensure(
            (!request.creator_id || Number(request.creator_id) === c.id) &&
                trial.activity_id === row.id &&
                trial.map_id === c.state.world.map_id &&
                trial.return_world.map_id === request.map_id &&
                (trial.switch_step_accepted === true || [1, 4].includes(trial.status)),
            'Cultivation examination return is not ready',
            ErrorCode.ActivityGrowUpInvalidStage,
        )
        // An accepted insolvent run has already become a fresh inactive run.
        // The owned terminal trial is the return proof; requiring a new-run
        // admission here would strand the player after settlement.
        return { returningTrial: true }
    }
    const { entry } = catalog.require(c.state, c.now, row.id, [60]),
        g = catalog.growup.ensure(entry, row.systemId),
        receipt = entry.growupRuntime?.presentationEntry
    ensure(
        (!row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId)) &&
            g.cur_starting_id > 0 &&
            receipt?.version === 1 &&
            receipt.map_id === request.map_id &&
            receipt.run_guid === g.guid,
        'Cultivation presentation entry has not been admitted',
        ErrorCode.ActivityGrowUpInvalidStage,
    )
    ensure(
        !request.creator_id || Number(request.creator_id) === c.id,
        'Cultivation presentation belongs to another player',
        ErrorCode.InvalidArgument,
    )
    ensure(
        !c.state.storyCampaign &&
            !c.state.entrust?.run &&
            !c.state.multiCampaign &&
            !c.state.abyssRun &&
            !c.state.sharedTeamRun,
        'Finish the active dungeon before entering cultivation',
        ErrorCode.ActivityGrowUpInvalidStage,
    )
    // Official9103 line407 uses the neutral origin with point/area/angle0.
    // Scenario's configured spawner owns the actual display actor placement.
    return { position: { map_id: request.map_id, point_id: 0, area_id: 0, pos: { x: 0, y: 0, z: 0 }, angle: 0 } }
}
