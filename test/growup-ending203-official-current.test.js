import test from 'node:test'
import assert from 'node:assert/strict'
import sample from './fixtures/growup60002-official-20261219.json' with { type: 'json' }
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { cultivationScore } from '../src/growup-score.js'
import { growupEndingRewardRule } from '../src/growup-ending-rewards.js'
import { committedPlayer } from './helpers/committed-player.js'

test('official first ordinary203 live ending pays700 once with2400 sync, score10302 matches and failed encoding rolls back', () => {
    const f = endingRewardFixture('ending203-official')
    try {
        assert.equal(cultivationScore(f.game.activities.growup, 60002, sample.ending).total, sample.ending.top_rating)
        f.ready()
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 311 })
        f.call('WorldPoint', { point_id: 0 })
        f.restart(203)
        f.ready(313)
        // Explicit private balance checkpoint matching the user's confirmed
        // pre-capture1700. It is not a claim that prior activity rewards total1700.
        f.store.transact(f.session.id, 0, (state) => {
            grantRewards(f.tables, state, [{ itemtype: 10, itemid: 1004, itemnum: 1200 }])
        })
        assert.equal(f.balance(), String(sample.reward.before))
        const request = f.protocol.byName.get('CSProtoCultTrialSwitchStep'),
            frame = {
                id: request.id,
                seq: 70003,
                payload: f.protocol.encode(request.req, { activity_id: 60002, trial_id: 313 }),
            },
            before = structuredClone(f.state()),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoSyncPlayerData')
        f.protocol.encode = function (type, ...args) {
            if (type === sync.rsp) throw Error('ending203-points-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /ending203-points-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.game.dispatch(f.session, frame)
        assert.equal(f.balance(), String(sample.reward.after))
        assert.equal(
            f.protocol
                .decode(sync.rsp, packets.find((packet) => packet.id === sync.id).payload)
                .attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val,
            '2400',
        )
        f.game.dispatch(f.session, frame)
        assert.equal(f.balance(), '2400')
        const receipt = Object.values(f.entry().growupEndingRewards.receipts).find((row) => row.ending_id === 203)
        assert.equal(receipt.amount, 700)
        assert.equal(receipt.source, 'trial-completion')
        assert.equal(growupEndingRewardRule(f.game.activities.tables, receipt.facts, 'sweep-completion'), null)
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...receipt.facts, completed_before: [201, 202, 203] },
                'trial-completion',
            ),
            null,
        )
        assert.equal(
            growupEndingRewardRule(f.game.activities.tables, { ...receipt.facts, difficulty: 1 }, 'trial-completion'),
            null,
        )
        f.store.flushPending()
        const persisted = committedPlayer(f.store, f.session.id).persisted
        assert.equal(persisted.player.attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val, '2400')
        assert.equal(
            Object.values(persisted.activities[60002].growupEndingRewards.receipts).find((row) => row.ending_id === 203)
                .amount,
            700,
        )
    } finally {
        f.store.close()
    }
})
