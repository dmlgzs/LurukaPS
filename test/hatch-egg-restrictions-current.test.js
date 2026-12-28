import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { applyHatchEffects, validateHatchEffects } from '../src/hatch-effects.js'

test('6038 selected egg respects its no-flash notice through 6506, 6111 and 6517', () => {
    const f = petModelFixture('selected-no-flash-egg')
    let now = 1800000000
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 40
            grantRewards(f.tables, s, [
                { itemtype: 13, itemid: 30231, itemnum: 1 },
                { itemtype: 3, itemid: 1600050, itemnum: 1 },
                { itemtype: 3, itemid: 1000001, itemnum: 1 },
            ])
        })
        f.call('BuildLocate', {
            build_id: 30231,
            locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
        })
        const build = f.state().home.builds.find((b) => b.build_id === 30231 && b.build_type === 12).guid
        const opened = f.call('BatchUseItem', { items: [{ itemid: 1600050, num: 1, args: ['14', '50001001'] }] })
        const decode = (frames, id) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
        const [reward] = decode(opened, 6038).rewards
        assert.equal(reward.itemid, 50001001)
        const egg = Number(reward.guid)
        assert.deepEqual(f.state().petEggs.find((e) => e.guid === egg).egg_affix, [])
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        f.call('SetEggCatchCard', { egg_guid: egg, catch_card_id: 1000001 })
        // Four identical test words produce base roll 9958 on this builder.
        f.game.rng = (max) => (max === 0x100000000 ? 72 : 0)
        f.call('HatchPetEgg', { build_guid: build, egg_guid: egg })
        const [job] = f.state().home.productionJobs[build]
        now = job.start + job.seconds
        const frames = f.call('ProductFinish', { guid: build, product_guids: [job.guid] })
        const receipt = f.state().hatchReceipts[build + ':' + egg]
        assert.equal(receipt.petId, 500871)
        assert.equal(receipt.appearance.rolled_special, 2)
        assert.equal(receipt.appearance.routed_special, 0)
        assert.deepEqual(
            receipt.appearance.effective_weights.map((r) => r.weight),
            [10000, 0, 0, 0, 0, 0],
        )
        assert.equal(receipt.appearance.transfers.find((r) => r.from === 2).reason, 'egg-excludes-flash')
        assert.equal(receipt.flash_genes, undefined)
        const pet = f.state().pets.find((p) => p.guid === receipt.petGuid)
        assert.equal(pet.special, 0)
        assert.equal(decode(frames, 6517).pet_infos.pets.find((p) => p.guid === pet.guid).special, 0)
        assert(frames.findIndex((p) => p.id === 6517) < frames.findIndex((p) => p.id === 6111))

        // The same species in a different egg may still roll flash.
        const other = { config_id: pet.config_id }
        applyHatchEffects(f.tables, other, validateHatchEffects(f.tables, { configid: 50003001 }), () => 9958)
        assert.equal(other.special, 2)
    } finally {
        f.store.close()
    }
})
