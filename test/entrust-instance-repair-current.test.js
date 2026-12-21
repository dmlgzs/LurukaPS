import test from 'node:test'
import assert from 'node:assert/strict'
import { mainEntrustFixture } from './main-entrust-clear-fixture.js'

test('legacy commission records without an instance counter can settle a real victory', () => {
    const f = mainEntrustFixture('entrust-instance-legacy-counter')
    try {
        f.edit((state) => {
            state.entrust = { records: {}, starRewards: {} }
            state.lastDungeonTeamOption = { version: 1, instance_id: 7, stay: false }
        })
        f.win(1)
        assert.equal(f.run().instance_id, 8)
        assert.equal(f.run().battle_complete, true)
        assert.equal(f.state().mainEntrustClearRevision, 1)
        assert.equal(f.state().entrust.nextInstanceId, 9)
    } finally {
        f.close()
    }
})

test('login repairs a saved zero instance and keeps its attached receipts together', () => {
    const f = mainEntrustFixture('entrust-instance-legacy-run')
    try {
        f.begin(1)
        f.edit((state) => {
            const run = state.entrust.run
            state.entrust.nextInstanceId = null
            run.instance_id = 0
            run.favor_entry = { instance_id: 0, marker: 'entry' }
            run.dungeon_favor_receipts = { a: { instance_id: 0, marker: 'paid' } }
            run.repeat_favor_receipts = { b: { instance_id: 0 } }
            run.repeat_formation = { instance_id: 0 }
            run.chest_given_up = { instance_id: 0 }
            run.shared_victory = { entry_instance_id: 0 }
            state.lastDungeonTeamOption = { version: 1, instance_id: 0, stay: false }
            state.lastSharedSceneExit = { entry_instance_id: 0 }
            state.lastCampaignRestart = { from_instance_id: 6, to_instance_id: 0 }
        })
        f.login()
        const state = f.state(),
            run = state.entrust.run
        assert.equal(run.instance_id, 7)
        assert.equal(state.entrust.nextInstanceId, 8)
        for (const key of ['favor_entry', 'repeat_formation', 'chest_given_up']) assert.equal(run[key].instance_id, 7)
        assert.deepEqual(run.dungeon_favor_receipts.a, { instance_id: 7, marker: 'paid' })
        assert.equal(run.repeat_favor_receipts.b.instance_id, 7)
        assert.equal(run.shared_victory.entry_instance_id, 7)
        assert.equal(state.lastDungeonTeamOption.instance_id, 7)
        assert.equal(state.lastSharedSceneExit.entry_instance_id, 7)
        assert.equal(state.lastCampaignRestart.from_instance_id, 6)
        assert.equal(state.lastCampaignRestart.to_instance_id, 7)
        f.login()
        assert.equal(f.run().instance_id, 7)
        assert.equal(f.state().entrust.nextInstanceId, 8)
    } finally {
        f.close()
    }
})
