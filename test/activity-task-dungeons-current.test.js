import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { activityTaskDungeon } from '../src/activity-task-dungeons.js'
import { storySceneDefeated } from '../src/story-campaign.js'

// Use an existing single-dialogue graph in a private table view. Neither
// of the new activity buttons exists in the default directory.
function source(combat = false) {
    const t = new Tables(configuration().tables)
    t.cache.set('game', [
        { title: 'JIYI_PAVILLION_TASK_DUNGEON', value: '10600' },
        { title: 'JIYI_PAVILLION_TASK_GUIDE', value: '500028' },
    ])
    t.cache.set('game_events', [{ id: 12001, type: 160 }])
    t.cache.set(
        'dungeon',
        t.get('dungeon').map((row) => (row.id === 10600 ? { ...row, victoryCondition: '2500#99016#0#0#1' } : row)),
    )
    if (!combat)
        t.cache.set(
            'worldmap_6201001',
            t.get('worldmap_6201001').filter((row) => row.spawnerId !== 99016),
        )
    return t
}
test('direct activity guide needs the committed dialogue of the active attempt, not prior task or scene history', () => {
    const tables = source()
    const state = {
        storyCampaign: {
            status: 2,
            dungeon_id: 10600,
            map_id: 6201001,
            scenes: [6201001],
            task_ids: [500028],
            start_time: 100,
        },
        world: { map_id: 6201001 },
        tasks: [],
        taskRecords: [{ task_id: 500028, count: 1, time: 101 }],
        taskEpochs: { 500028: 2 },
        taskEvents: { '500028:1:2:0': 1 },
        taskFinishReceipts: { '500028:1': [] },
    }
    assert.equal(storySceneDefeated(tables, state), false)
    state.taskFinishReceipts['500028:2'] = []
    assert.equal(storySceneDefeated(tables, state), false)
    state.taskEvents['500028:2:2:0'] = 1
    assert.equal(storySceneDefeated(tables, state), true)
    state.storyCampaign.status = 4
    assert.equal(storySceneDefeated(tables, state), false)
    assert.throws(() => activityTaskDungeon(source(true), 10600), { code: ErrorCode.FunctionClosed })
})
