import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'

export const sceneBoss = ((3n << 56n) | 4100002n).toString()
export function story600004Fixture(name) {
    const previous = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    let f
    try {
        f = petModelFixture(name)
    } finally {
        if (previous === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previous
    }
    f.store.transact(f.session.id, 0, (s) => {
        const graph = new TaskGraphs(f.tables).get(600004),
            task = acceptTask(graph, s, 1800000000)
        task.nodes = [{ ...makeNode(graph, 2, s), client_before: true }]
        task.finish_nodes = [1]
        task.start_time = 1800000000
        s.tasks = [task]
        s.taskEpochs[600004] = 1
        s.taskEvents = { '600004:0:2:0': 1 }
        s.taskRecords = f.tables
            .get('task')
            .filter((row) => row.type === 1)
            .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 630401101)))
        s.world.client_loaded = true
        s.storyCampaign = {
            dungeon_id: 10083,
            group_id: 231,
            difficulty: 1,
            instance_id: 1,
            scenes: [6304011],
            map_id: 6304011,
            completed_scenes: [],
            task_ids: [600004],
            status: 2,
            stage_conditions: false,
            start_time: 1800000000,
            initialized_scene: 6304011,
            task_context_loaded_map: 6304011,
        }
        delete s.pendingTaskScene
        delete s.pendingTaskStorySync
        delete s.combat
        ensureStoryCampaignScene(f.tables, s, 1800000000)
    })
    f.store.flushPending()
    return { ...f, progress: () => f.state().taskEvents?.['600004:1:2:0'] ?? 0 }
}
