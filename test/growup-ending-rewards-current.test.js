import test from 'node:test'
import assert from 'node:assert/strict'
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { spendCurrency } from '../src/inventory.js'
import { growupEndingRewardRule } from '../src/growup-ending-rewards.js'

test('9617/9613 share observed ending rewards, duplicate requests cannot double-credit and unobserved conditions remain pending', () => {
    const f = endingRewardFixture('ending-rewards-current')
    try {
        f.ready()
        const req = { activity_id: 60002, trial_id: 311 },
            request = f.protocol.byName.get('CSProtoCultTrialSwitchStep'),
            frame = { id: request.id, seq: 70000, payload: f.protocol.encode(request.req, req) },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byName.get('CSProtoSyncPlayerData').rsp) throw Error('ending-points-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /ending-points-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'currency, ending and reward receipt roll back together')
        const packets = f.game.dispatch(f.session, frame),
            firstRun = f.entry().growup.guid,
            update = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id)
        assert.equal(f.balance(), '500')
        assert.equal(
            f.protocol
                .decode(f.protocol.byId.get(update.id).rsp, update.payload)
                .attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val,
            '500',
        )
        f.game.dispatch(f.session, frame)
        assert.equal(f.balance(), '500')
        f.call('WorldPoint', { point_id: 0 })
        f.restart()
        f.checkpoint()
        const sweep = f.protocol.byName.get('CSProtoSweepCultTrial'),
            sweepFrame = { id: sweep.id, seq: 70001, payload: f.protocol.encode(sweep.req, req) }
        f.game.dispatch(f.session, sweepFrame)
        const secondRun = f.entry().growup.guid
        assert.notEqual(secondRun, firstRun)
        assert.equal(f.balance(), '1000', 'a genuinely new repeat round earns its own500')
        f.game.dispatch(f.session, sweepFrame)
        assert.equal(f.balance(), '1000')
        assert.equal(Object.keys(f.entry().growupEndingRewards.receipts).length, 2)
        f.restart(202)
        f.ready(312)
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 312 })
        assert.equal(f.balance(), '1700', 'the separately observed first202 live ending earns700, not a500 fallback')
        const facts = {
            version: 1,
            system_id: 60002,
            starting_id: 202,
            ending_id: 202,
            difficulty: 0,
            trial_id: 312,
            completed_before: [201, 202],
        }
        assert.equal(growupEndingRewardRule(f.game.activities.tables, facts, 'trial-completion'), null)
        assert.equal(
            growupEndingRewardRule(
                f.game.activities.tables,
                { ...facts, ending_id: 203, trial_id: 313 },
                'trial-completion',
            ),
            null,
        )
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(saved.player.attr_infos.attrs.find((row) => row.attr_id === 1004).attr_val, '1700')
        assert.equal(Object.keys(saved.activities[60002].growupEndingRewards.receipts).length, 3)
    } finally {
        f.store.close()
    }
})

test('login and activity entry leave historical missing rewards untouched while preserving existing receipts and diagnostics', () => {
    const f = endingRewardFixture('ending-rewards-recovery')
    try {
        f.ready()
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 311 })
        f.call('WorldPoint', { point_id: 0 })
        const paid = structuredClone(f.entry().growupEndingRewards)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.balance(), '500')
        assert.deepEqual(f.entry().growupEndingRewards, paid)
        f.store.transact(f.session.id, 0, (s) => {
            // Old local version saved this real completion but had no currency producer.
            spendCurrency(s, 1004, 500)
            delete s.activities[60002].growupEndingRewards
        })
        const permanent = structuredClone(f.entry().growupPermanent)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.balance(), '0')
        assert.equal(f.entry().growupEndingRewards, undefined, 'login does not create a historical reward scan ledger')
        assert.deepEqual(f.entry().growupPermanent, permanent)
        f.call('ActivityConditionOpen', { u32: 60002 })
        f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
        assert.equal(f.balance(), '0')
        assert.equal(f.entry().growupEndingRewards, undefined, 'activity initialization and entry do not backfill')
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                receipt = Object.values(entry.growupPermanent.endings)[0]
            entry.growupEndingRewards = {
                ...structuredClone(paid),
                pending: { diagnostic: { reason: 'unobserved-reward-conditions', facts: { version: 1 } } },
            }
            receipt.source = 'legacy-ending'
            receipt.observed_at = receipt.earned_at
            delete receipt.earned_at
        })
        const retained = structuredClone(f.entry().growupEndingRewards)
        f.call('EnterGame', { open_id: f.name }, {})
        f.call('ActivityConditionOpen', { u32: 60002 })
        f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
        assert.equal(f.balance(), '0', 'old imported records and pending facts are never replayed')
        assert.deepEqual(f.entry().growupEndingRewards, retained, 'keep prior paid receipts and diagnostics unchanged')
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupEndingRewards,
            retained,
        )
    } finally {
        f.store.close()
    }
})
