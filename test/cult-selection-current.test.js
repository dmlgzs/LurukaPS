import test from 'node:test'
import assert from 'node:assert/strict'
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('10400 reserves selectTrailId for the confirmed ending and 9610 cannot silently change it', () => {
    const f = endingRewardFixture('cult-ending-selection-wire')
    try {
        const id = 60002,
            selection = { activity_id: id, trial_id: 311 },
            other = { activity_id: id, trial_id: 312 }
        const read = (packets) =>
            f.protocol
                .decode(f.protocol.byId.get(10400).rsp, packets.find((p) => p.id === 10400).payload)
                .activitys.find((a) => a.id === id).data.grow_up
        const first = read(f.call('ActivityGrowUpTouchHeadReq', { activity_id: id }))
        assert.equal(first.select_trail_id, 0)
        assert.equal(f.entry().growup.select_trail_id, 111)
        f.checkpoint()
        f.store.transact(f.session.id, 0, (state) => {
            state.activities[id].growup.select_trail_id = 0
        })
        assert.throws(() => f.call('EnterCultTrial', selection), { code: ErrorCode.CultTrailNotSelectTrial })
        assert.equal(read(f.call('SelectCultTrial', selection)).select_trail_id, 311)
        f.call('SelectCultTrial', selection)
        const saved = structuredClone(f.state())
        assert.throws(() => f.call('SelectCultTrial', other), { code: ErrorCode.AlreadySelectTrial })
        assert.throws(() => f.call('EnterCultTrial', other), { code: ErrorCode.CultTrailSelectTrialNotEqual })
        assert.deepEqual(f.state(), saved)
        f.call('EnterCultTrial', selection)
        assert.equal(f.state().cultTrial.trial_id, 311)
    } finally {
        f.store.close()
    }
})
