import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode, nodeConditions } from '../src/tasks.js'
import { normalSuccessorFlow } from './prefix-correction-flow.js'
import { currentWingsStoryProfiles } from './next107016-story-profiles.js'

test('source-qualified built-in stories complete the current107016 node32 handoff without a full chapter replay', () => {
    const f = petModelFixture('solo-current-late-story-handoff'),
        graphs = new TaskGraphs(f.tables),
        graph = graphs.get(107016),
        node = graph.nodes.get(32),
        condition = nodeConditions(node)[0],
        scene = condition.__type_TaskConditionBaseData.__type_TaskCondInSceneData.sceneId,
        calls = [],
        watches = []
    try {
        assert.equal(condition.conditionId, 2519)
        assert.equal(condition.contentType, 16400)
        assert.equal(scene, 100)
        // Trusted slice checkpoint only. These prerequisites are not claimed
        // to have been earned through a replay, and no live save is edited.
        f.store.transact(f.session.id, 0, (draft) => {
            draft.player.basic_info.lv = 20
            draft.taskRecords = [{ task_id: 106016, count: 1, time: 1799999999 }]
            draft.taskEpochs ??= {}
            draft.taskEpochs[107016] = 1
            Object.assign(draft.world, f.tables.position(f.tables.find('world_borthpos', 10053)))
            draft.tasks = [
                {
                    task_id: 107016,
                    nodes: [makeNode(graph, 32, draft)],
                    finish_nodes: [...node.prevNodeIdList],
                    reward_nodes: [],
                },
            ]
            delete draft.pendingTaskScene
            delete draft.pendingTaskStorySync
        })
        const call = (name, request) => {
            calls.push({ name, request })
            return f.call(name, request)
        }
        const driver = {
            graphs,
            call,
            move: () => assert.fail('Node32 has no movement input'),
            playStory(id) {
                const profile = currentWingsStoryProfiles.get(id)
                assert(profile, 'Current source profile is required: ' + id)
                const [type, tag, clicks] = profile
                assert.equal(type, f.tables.find('story', id).storyType)
                call('SetStoryId', { story_id: id, story_type: type, tag, param: clicks, is_skip: false })
                watches.push(id)
            },
        }
        const flow = normalSuccessorFlow(f, driver)
        flow.step(107016)
        assert.deepEqual(watches, [101835, 101836])
        assert.deepEqual(
            calls.map((row) => row.name),
            [
                'MultiTaskClientBefore',
                'ClientBehaviourRecord',
                'TaskClientCondAfter',
                'SetStoryId',
                'SetStoryId',
                'MultiTaskClientAfter',
            ],
        )
        assert.deepEqual(calls[1].request, { key: 2519, args: [scene, 107016, 32, 0, 1] })
        const task = f.state().tasks.find((row) => row.task_id === 107016)
        assert(task.finish_nodes.includes(32))
        assert.deepEqual(
            task.nodes.map((row) => row.node_id),
            [33],
        )
        assert.equal(task.nodes[0].client_before, false)
        for (const id of watches) {
            const [type, tag] = currentWingsStoryProfiles.get(id)
            assert(f.state().storyWatches[`${id}:${type}:${tag}`].full_watch)
        }
        assert.equal(f.state().world.map_id, scene)
        assert.equal(flow.visits.length, 1)
        assert.equal(currentWingsStoryProfiles.size, 59)
    } finally {
        f.store.close()
    }
})
