import { petModelFixture } from './pet-model-fixture.js'

export function qualifiedGrowupFixture(name, starting = 201, difficulty = 0, file = ':memory:') {
    const f = petModelFixture(name, file)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        // A post-main activity fixture must also stand at a real world return
        // point; completing task records alone can leave the starter task map.
        const origin = f.tables
            .get('world_borthpos')
            .find((point) => point.mainPoint && f.tables.find('world_city', point.cityId)?.type === 1)
        Object.assign(s.world, f.tables.position(origin))
        const required = [
            ...f.tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => row.id),
            ...f.tables
                .get('game_events')
                .filter((row) => row.type === 60)
                .map((row) => row.guideTaskId)
                .filter(Boolean),
        ]
        s.taskRecords = [...new Set(required)].map((id) => ({ task_id: id, count: 1, time: 1 }))
    })
    f.call('EnterGame', { open_id: f.name }, {})
    f.call('ActivityGrowUpStartSelectReq', {
        activity_id: 60002,
        starting_id: starting,
        starting_difficult_lv: difficulty,
        select_assist_char_ids: [],
    })
    f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
    f.call('EnterWorldMap', { map_id: f.game.activities.growup.config(60002).sceneID, point_id: 0 })
    return { ...f, entry: () => f.state().activities[60002] }
}
