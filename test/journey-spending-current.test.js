import test from 'node:test'
import assert from 'node:assert/strict'
import { forgeFixture } from './forge-progress-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { spendCurrency } from '../src/inventory.js'
import { resourceSpendingValue } from '../src/resource-spending-progress.js'
import { markAdminAcquisitionDraft, refundAcquisitionContext } from '../src/home-currency-acquisition.js'
import { withCurrencySpendingRequest, bindCurrencySpendingContext } from '../src/currency-spending-context.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'

test('current15012 records actual shop and designated-forge costs atomically, without balance backfill, replay or reward income', () => {
    const f = forgeFixture('journey-spending-current'),
        protocol = f.protocol,
        encode = protocol.encode.bind(protocol),
        target = 2030508,
        materialTarget = 2030402,
        coins = () => BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === 103).attr_val),
        value = (tokens) => resourceSpendingValue(f.tables, f.state(), tokens),
        decode = (packets, name) => {
            const entry = protocol.byName.get(name),
                packet = packets.find((p) => p.id === entry.id)
            assert(packet, name)
            return protocol.decode(entry.rsp, packet.payload)
        }
    try {
        f.edit((s) => {
            // Only unrelated tab/station/cash checkpoints. No spending receipt
            // or tested target is supplied by this setup.
            s.journey.tasks[20000] = { complete: true, claimed: true }
            s.journey.claimRevision++
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 103, itemnum: 1000000 }])
        })
        const login = f.reload()
        assert.equal(value([15012, 10, 103, 50000]), 0)
        assert.equal(value([15012, 3, 605111, 1]), 0)
        assert.equal(value([15012, 10, 901, 1]), null)
        assert.equal(
            decode(login, 'SCProtoJourneySync').journey_target.find((r) => r.target_id === target).target_progress[0]
                .condition_val,
            0,
        )
        const entry = protocol.byName.get('CSProtoShopBuyItems'),
            frame = {
                id: entry.id,
                seq: 298001,
                payload: protocol.encode(entry.req, {
                    shop_id: 200024,
                    items: [{ slot_id: 2040402, goods_id: 2040402, times: 6 }],
                }),
            },
            before = f.store.load(f.session.id)
        try {
            protocol.encode = (name, data) => {
                if (name === entry.rsp) throw Error('spending response codec rollback')
                return encode(name, data)
            }
            assert.throws(() => f.game.dispatch(f.session, frame), /spending response codec rollback/)
            assert.deepEqual(f.store.load(f.session.id), before)
        } finally {
            protocol.encode = encode
        }
        const replay = new ReplayWindow()
        let packets
        const send = () => {
            const cached = replay.find(frame)
            if (cached) return cached
            packets = f.game.dispatch(f.session, frame)
            const bytes = packets.map((p) => encodeFrame(p, p.payload))
            replay.save(frame, bytes)
            return bytes
        }
        const oldCoins = coins(),
            response = send(),
            spent = Number(oldCoins - coins())
        assert.equal(spent, 60000, 'current costId is the payable tariff')
        assert.equal(value([15012, 10, 103, 50000]), spent)
        assert.equal(value([15012, 10, 103, 500000]), spent, 'one fact serves both thresholds without double counting')
        const synced = decode(packets, 'SCProtoJourneySync').journey_target.find((r) => r.target_id === target)
        assert.equal(synced.target_progress[0].condition_val, 50000)
        assert.equal(synced.target_reward_status, 1)
        assert(
            packets.findIndex((p) => p.id === protocol.byName.get('SCProtoJourneySync').id) <
                packets.findIndex((p) => p.id === entry.id),
        )
        const saved = structuredClone(f.state().resourceSpendingProgress)
        assert.strictEqual(send(), response)
        assert.deepEqual(f.state().resourceSpendingProgress, saved)
        const admin = structuredClone(f.state())
        withCurrencySpendingRequest(() => {
            bindCurrencySpendingContext({ state: admin, tables: f.tables, now: 1800000000 })
            markAdminAcquisitionDraft(admin)
            spendCurrency(admin, 103, 1)
        })
        assert.deepEqual(admin.resourceSpendingProgress, saved)
        const refund = structuredClone(f.state())
        grantRewards(f.tables, refund, [{ itemtype: 10, itemid: 103, itemnum: spent }], 0, refundAcquisitionContext())
        assert.deepEqual(refund.resourceSpendingProgress, saved)
        const accepted = f.start(1)
        assert.equal(value([15012, 3, 605111, 1]), 1)
        assert.equal(f.state().journey.targets[materialTarget].complete, true)
        assert.equal(accepted.jobs.length, 1)
        assert.equal(f.state().resourceSpendingProgress.counts['10:103'], String(spent))
        const claim = decode(f.call('JourneyTaskFinish', { u32s: [30508] }), 'CSProtoJourneyTaskFinish')
        assert(claim.rewards.length > 0)
        assert.equal(f.state().journey.targets[target].claimed, true)
        assert.deepEqual(decode(f.call('JourneyTaskFinish', { u32s: [30508] }), 'CSProtoJourneyTaskFinish').rewards, [])
        const final = structuredClone(f.state().resourceSpendingProgress)
        f.store.flushPending()
        assert.deepEqual(
            JSON.parse(f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state)
                .resourceSpendingProgress,
            final,
        )
        f.reload()
        assert.deepEqual(f.state().resourceSpendingProgress, final)
        assert.equal(f.state().journey.targets[target].claimed, true)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
