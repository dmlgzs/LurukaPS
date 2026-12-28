import test from 'node:test'
import assert from 'node:assert/strict'
import { forgeFixture } from './forge-progress-fixture.js'
import { createPets } from '../src/pets.js'
import { forgeQualityWeights, createCustomOrnaments } from '../src/ornaments.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('10202 uses current quality weights per piece and keeps them on worker replacement, login and 6029 retry', () => {
    const f = forgeFixture('forge-quality-current')
    const { tables, protocol } = f
    try {
        const weights = (id, score) => forgeQualityWeights(tables, id, score).map((x) => x.weight)
        assert.deepEqual(weights(50068, 0), [250, 325, 300, 100, 25])
        assert.deepEqual(weights(50068, 50), [90, 385, 361, 149, 74])
        assert.deepEqual(weights(50017, 50), [1, 80, 91, 69])
        assert.deepEqual(weights(50032, 50), [1, 80, 91, 69])
        assert.throws(
            () => weights(50068, 101),
            (e) => e.code === ErrorCode.HomeNoProductConf,
        )
        const [artisan, substitute] = f.edit((s) => {
            s.world.map_id = Number(tables.get('game').find((r) => r.title === 'HOME_ID').value)
            s.home.level = 10
            return [500181, 500185].map((id) => {
                const [pet] = createPets(tables, s, id, 1, 1001, () => 0)
                pet.satiety_val = 100
                pet.talent_id = []
                return pet.guid
            })
        })
        const station = (pet_guid) =>
            f.call('PetStationed', { pet_guid, build_guid: 200, build_type: 1, out_hub: true })
        station(artisan)
        const plan = f.plan(4, true, 2)
        assert.equal(plan.laborScore, 50)
        assert(plan.leaves.has(50068))
        f.edit((s) =>
            grantRewards(
                tables,
                s,
                plan.costs.map((r) => ({ ...r, itemnum: r.itemnum * 2 })),
            ),
        )
        const draws = [90, 1058]
        f.game.rng = (limit) => {
            if (limit !== 1059) return 0
            assert(draws.length, 'quality cannot be redrawn')
            return draws.shift()
        }
        f.call('ProductOrnamentStart', {
            build_guid: 200,
            product_id: 4,
            designated_item_id: 50068,
            count: 2,
            select_material: plan.selectMaterial,
        })
        const jobs = () => f.state().home.productionJobs[200]
        const sealed = jobs().map((j) => j.forgeQuality)
        assert.deepEqual(draws, [])
        assert.deepEqual(
            sealed,
            [2, 5].map((quality) => ({ customId: 50068, laborScore: 50, quality })),
        )
        station(substitute)
        assert.notEqual(f.plan(4).laborScore, 50)
        f.reload()
        assert.deepEqual(
            jobs().map((j) => j.forgeQuality),
            sealed,
        )
        const pending = jobs()
        f.due(pending)
        const prior = f.state()
        const encode = protocol.encode.bind(protocol)
        try {
            protocol.encode = (type, ...args) => {
                if (type === protocol.byId.get(6029).rsp) throw Error('quality claim rollback')
                return encode(type, ...args)
            }
            assert.throws(() => f.finish(pending), /quality claim rollback/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state(), prior)
        const packets = f.finish(pending)
        const decode = (id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
        const owned = f.state().ornaments.slice(-2)
        assert.deepEqual(
            owned.map((o) => o.quality),
            [2, 5],
        )
        assert.deepEqual(
            decode(6029).ornaments.map((o) => o.quality),
            [2, 5],
        )
        assert.deepEqual(
            decode(6111)
                .reward.rewards.filter((r) => r.itemtype === 15)
                .map((r) => String(r.guid)),
            owned.map((o) => String(o.guid)),
        )
        assert.throws(() => f.finish(pending))
        assert.deepEqual(f.state().ornaments.slice(-2), owned)
        // Same draw in the generic reward builder still uses base weights.
        assert.equal(createCustomOrnaments(tables, {}, 50068, 1, () => 90)[0].quality, 1)
    } finally {
        f.store.close()
    }
})
