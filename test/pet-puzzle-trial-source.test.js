import test from 'node:test'
import assert from 'node:assert/strict'
import { puzzleFixture, puzzlePolicy, puzzleTables } from './pet-puzzle-progress-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { petPuzzleContextActor } from '../src/pet-puzzle-progress.js'

test('current 5987 registration then isolated map102 9133 seals a temporary pet puzzle once and retains it after trial exit', () => {
    const f = puzzleFixture('puzzle-real-trial-source', ':memory:', false)
    try {
        const graph = new TaskGraphs(puzzleTables).get(106002)
        f.edit((s) => {
            Object.assign(s.world, puzzleTables.position(puzzleTables.find('world_borthpos', 10201)))
            s.tasks = [
                {
                    task_id: 106002,
                    nodes: [makeNode(graph, 59, s)],
                    finish_nodes: [1, 56, 65, 61, 58, 63, 62, 57],
                    reward_nodes: [],
                    client_trace: true,
                },
            ]
            s.taskRecords = [{ task_id: 106001, count: 1, time: 1799999999 }]
            s.taskEpochs[106002] = 1
            delete s.pendingTaskStorySync
            delete s.pendingTaskScene
        })
        f.call('TrialGroupChange', { open: true, trial_id: 2 })
        f.call('EnterWorldMap', { map_id: 104, point_id: 10401, task_id: 106002, node_id: 59, client_trans_data: 2 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('TryCreateWorldObj', { objs: [((3n << 56n) | 600003n).toString()] })
        f.call('TaskClientBefore', { task_id: 106002, node_id: 59 })
        f.call('TrialGroupChange', { open: true, trial_id: 3 })
        const pet = f.state().trialGroup.pets[0]
        const entries = puzzlePolicy.worlds.filter((r) => r.map === 102)
        assert.equal(entries.length, 2)
        const context = { ext_type: 1, ext_uint32_1: entries[0].attribute, ext_uint64_1: pet.guid }
        assert.ok(
            String(puzzleTables.find('pet', pet.config_id).element)
                .split('|')
                .map(Number)
                .includes(context.ext_uint32_1),
        )
        assert.equal(petPuzzleContextActor(puzzleTables, f.state(), context)?.scope, 'registered-temporary')
        const wrongOwner = structuredClone(f.state())
        wrongOwner.trialGroup.pets[0].hero_id = '0'
        assert.equal(petPuzzleContextActor(puzzleTables, wrongOwner, context), null)
        // Map 104 has no marked puzzle. Use the existing map 102 checkpoint
        // for the interaction only, without claiming this is a story route.
        f.finishWorld(entries[0], context)
        assert.equal(f.state().petPuzzleProgress.revision, 1)
        assert.equal(f.state().petPuzzleProgress.facts[`world:102:${entries[0].id}`].scope, 'registered-temporary')
        f.call('TrialGroupChange', { open: false, force: true })
        const ledger = f.state().petPuzzleProgress
        f.finishWorld(entries[1], context)
        assert.deepEqual(f.state().petPuzzleProgress, ledger)
        assert.equal(f.state().worldObjects[`102:${entries[1].id}`].complete, true)
    } finally {
        f.close()
    }
})
