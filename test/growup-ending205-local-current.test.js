import test from 'node:test'
import assert from 'node:assert/strict'
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { growupEndingRewardRule } from '../src/growup-ending-rewards.js'
import { committedPlayer } from './helpers/committed-player.js'

test('approved LOCAL ordinary205 first live ending pays700 once after its four-ending prerequisite without historical rewards', () => {
    const f = endingRewardFixture('ending205-local')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            const g = state.activities[60002].growup,
                trials = f.tables
                    .get('game_events_cul_trial')
                    .filter((row) => row.systemId === 60002 && row.difficult === 0)
            // Trusted previously completed book, not four replayed victories.
            // Keep full table-backed snapshots; do not relax205's entry gate
            // or turn historical records into new reward entitlements.
            g.end_data.complete_end = [201, 202, 203, 204].map((id, index) => ({
                id,
                top_rating: '0',
                chrs: [],
                starting_ids: [id],
                attrs: g.growup_train_attr.map((attr) => ({ ...attr, attr_value: 1000 })),
                trails: [1, 2, 3].map((phase) => {
                    const trial = trials.find(
                        (row) =>
                            row.phase === phase &&
                            (phase === 3 ? row.ending === id : String(row.staring).split('|').map(Number).includes(id)),
                    )
                    assert(trial)
                    return {
                        trail_id: trial.trialId,
                        star: 3,
                        score: '6000',
                        rate: 10000,
                        guid: String((BigInt(f.session.id) << 32n) | BigInt(101 + index)),
                    }
                }),
            }))
        })
        f.restart(205)
        assert.equal(f.balance(), '0', 'qualifying prior endings does not pay old rewards')
        f.ready(315)
        const request = f.protocol.byName.get('CSProtoCultTrialSwitchStep'),
            frame = {
                id: request.id,
                seq: 70005,
                payload: f.protocol.encode(request.req, { activity_id: 60002, trial_id: 315 }),
            },
            packets = f.game.dispatch(f.session, frame),
            sync = f.protocol.byName.get('CSProtoSyncPlayerData')
        assert.equal(f.balance(), '700')
        assert.equal(
            f.protocol
                .decode(sync.rsp, packets.find((packet) => packet.id === sync.id).payload)
                .attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val,
            '700',
        )
        f.game.dispatch(f.session, frame)
        assert.equal(f.balance(), '700')
        const receipt = Object.values(f.entry().growupEndingRewards.receipts).find((row) => row.ending_id === 205),
            rule = growupEndingRewardRule(f.game.activities.tables, receipt.facts, 'trial-completion')
        assert.equal(receipt.amount, 700)
        assert.equal(receipt.contract, 'local-ordinary-opening205-first-ending205-live')
        assert.deepEqual(receipt.facts.completed_before, [201, 202, 203, 204])
        assert.equal(rule.origin, 'LOCAL')
        assert.equal(rule.humanApproved, true)
        assert.equal(rule.officiallyVerified, false)
        assert.equal(growupEndingRewardRule(f.game.activities.tables, receipt.facts, 'sweep-completion'), null)
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...receipt.facts, completed_before: [...receipt.facts.completed_before, 205] },
                'trial-completion',
            ),
            null,
        )
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...receipt.facts, trial_id: 319, difficulty: 1 },
                'trial-completion',
            ),
            null,
        )
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(saved.player.attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val, '700')
        assert.equal(
            Object.values(saved.activities[60002].growupEndingRewards.receipts).find((row) => row.ending_id === 205)
                .amount,
            700,
        )
    } finally {
        f.store.close()
    }
})
