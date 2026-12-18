import { petModelFixture } from './pet-model-fixture.js'

export function qualifiedGrowupFixture(name, starting = 201, difficulty = 0) {
    const f = petModelFixture(name)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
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
    f.store.transact(f.session.id, 0, (s) => {
        s.world.map_id = f.game.activities.growup.config(60002).sceneID
        s.world.client_loaded = true
    })
    return { ...f, entry: () => f.state().activities[60002] }
}
