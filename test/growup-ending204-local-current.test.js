import test from 'node:test'
import assert from 'node:assert/strict'
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { growupEndingRewardRule } from '../src/growup-ending-rewards.js'
import { committedPlayer } from './helpers/committed-player.js'

test('approved LOCAL ordinary204 first live ending pays700 once with5008, rollback and persisted receipt', () => {
    const f = endingRewardFixture('ending204-local')
    try {
        f.ready()
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 311 })
        f.call('WorldPoint', { point_id: 0 })
        f.restart(204)
        f.ready(314)
        const before = structuredClone(f.state()),
            balance = BigInt(f.balance()),
            request = f.protocol.byName.get('CSProtoCultTrialSwitchStep'),
            frame = {
                id: request.id,
                seq: 70004,
                payload: f.protocol.encode(request.req, { activity_id: 60002, trial_id: 314 }),
            },
            sync = f.protocol.byName.get('CSProtoSyncPlayerData'),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === sync.rsp) throw Error('ending204-points-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /ending204-points-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.game.dispatch(f.session, frame),
            expected = String(balance + 700n)
        assert.equal(f.balance(), expected)
        assert.equal(
            f.protocol
                .decode(sync.rsp, packets.find((packet) => packet.id === sync.id).payload)
                .attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val,
            expected,
        )
        f.game.dispatch(f.session, frame)
        assert.equal(f.balance(), expected)
        const receipt = Object.values(f.entry().growupEndingRewards.receipts).find((row) => row.ending_id === 204),
            rule = growupEndingRewardRule(f.game.activities.tables, receipt.facts, 'trial-completion')
        assert.equal(receipt.amount, 700)
        assert.equal(receipt.contract, 'local-ordinary-opening204-first-ending204-live')
        assert.equal(rule.origin, 'LOCAL')
        assert.equal(rule.humanApproved, true)
        assert.equal(rule.officiallyVerified, false)
        assert.equal(growupEndingRewardRule(f.game.activities.tables, receipt.facts, 'sweep-completion'), null)
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...receipt.facts, completed_before: [...receipt.facts.completed_before, 204] },
                'trial-completion',
            ),
            null,
        )
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...receipt.facts, trial_id: 318, difficulty: 1 },
                'trial-completion',
            ),
            null,
        )
        f.store.flushPending()
        const persisted = committedPlayer(f.store, f.session.id).persisted
        assert.equal(persisted.player.attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val, expected)
        assert.equal(
            Object.values(persisted.activities[60002].growupEndingRewards.receipts).find((row) => row.ending_id === 204)
                .amount,
            700,
        )
    } finally {
        f.store.close()
    }
})
