import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'

test('a real accepted cultivation phase grants one interaction rest, separate from the travel dice count', () => {
    const f = permanentFixture('official-rest-phase-budget-current')
    try {
        f.unlock()
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_chance = 0
        })
        const frames = f.examination(1)
        assert.equal(f.g().cur_stage, 2)
        assert.equal(f.g().rest_interact_chance, 1)
        const next = f.decode(frames, 'CSProtoActivitySync').activitys.find((x) => x.id === 60001).data.grow_up
        assert.equal(next.rest_interact_chance, 1)
        f.call('CultTrialSwitchStep', { activity_id: 60001, trial_id: 101 })
        assert.equal(f.g().rest_interact_chance, 1)
        f.game.rng = (max) => max - 1
        const rest = { activity_id: 60001 }
        f.call('ActivityGrowUpRestReq', rest)
        assert.equal(f.g().rest_interact_pending_id, 3)
        assert.equal(f.g().rest_interact_chance, 0)
        f.call('ActivityGrowUpRestInteractSubmitReq', { ...rest, rest_id: 3, add_mood_val: 0 })
        assert.equal(f.g().rest_interact_pending_id, 0)
        const ordinary = f.decode(f.call('ActivityGrowUpRestReq', rest), 'CSProtoActivityGrowUpRestReq')
        assert.equal(ordinary.rest_id, 1)
    } finally {
        f.store.close()
    }
})
