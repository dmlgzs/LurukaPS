import assert from 'node:assert/strict'
import test from 'node:test'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import productionWorkPolicy from '../configs/production-work-policy.json' with { type: 'json' }
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
test('10772 observes only collected cards on aggregate, partial cancellation and direct claims', () => {
    const f = productionWorkGameFixture('nday-output-current', { productionWorkPolicy, layoutVersion: 5 })
    try {
        const { tables, game, call, protocol } = f
        const read = (packets, id) =>
            protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
        f.edit((s) => {
            game.systemUnlocks.prepare(s)
            grantRewards(tables, s, [
                { itemtype: 13, itemid: 110011, itemnum: 1 },
                { itemtype: 3, itemid: 312001, itemnum: 40 },
                { itemtype: 3, itemid: 317001, itemnum: 20 },
            ])
        })
        const guid = read(
            call('BuildLocate', {
                build_id: 110011,
                locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
            }),
            6105,
        ).guid
        const start = (count) => {
            call('ProductStart', { build_guid: guid, product_id: 501002, count })
            return f.state().home.productionJobs[guid][0]
        }
        const target = (packets) =>
            packets.some((p) => p.id === 10772) && read(packets, 10772).target_infos.find((r) => r.id === 10104)
        const one = start(3)
        f.advance(one.seconds * 3)
        const hub = () => call('GetAllBuildReward', { build_guid: [guid] })

        const encode = protocol.encode
        const initial = f.state()
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(10772).rsp) throw Error('production-nday-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(hub, /production-nday-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state(), initial)
        const check = (packets, ack, progress) => {
            assert.deepEqual(target(packets), { id: 10104, progress, state: progress >= 10 ? 1 : 0 })
            assert.equal(packets.filter((p) => p.id === 10772).length, 1)
            assert(packets.findIndex((p) => p.id === 10772) < packets.findIndex((p) => p.id === ack))
            assert.equal(f.state().home.craftCounts[501002], progress)
        }
        check(hub(), 6554, 3)
        assert.equal(target(hub()), false)
        const two = start(4)
        f.advance(two.seconds * 2)
        const partial = call('ProductCancel', { guid, product_guids: [two.guid] })
        check(partial, 6112, 5)
        const update = read(partial, 10772)
        assert.deepEqual(
            update.target_infos.map((row) => row.id),
            [10104],
        )
        assert.equal(update.unlock_day, undefined)
        assert.equal(update.total_count, undefined)
        assert.deepEqual(update.total_infos, [])
        const three = start(5)
        f.advance(three.seconds * 5)
        const direct = call('ProductFinish', { guid, is_all: true })
        check(direct, 6111, 10)
        assert.equal(
            direct.some((p) => p.id === 10400),
            false,
        )
        assert.equal(f.bag(1000002), 10)
    } finally {
        f.close()
    }
})
