import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { claimFarmStorage } from '../src/farm-storage.js'
import { cropRipe, harvestField } from '../src/handlers/farming.js'
import { prepareCropOutcomes } from '../src/crop-rewards.js'
import { cropStagePresentation } from '../src/home-automation.js'
import {
    initializePerennialPlant,
    waterPerennialCrop,
    preparePerennialCrops,
    perennialHarvestPlan,
} from '../src/perennial-crops.js'
import { prepareFruitTreeStars } from '../src/fruit-tree-star-runtime.js'

test('6102 tree import keeps sealed fruit across login, rejects missing products and begins only the next cycle', (t) => {
    const f = petModelFixture('fruit-copy')
    t.after(() => f.store.close())
    const { tables, protocol, game } = f
    const frames = f.call('EnterGame', { open_id: 'fruit-original' }, {})
    const source = structuredClone(f.state())
    const start = game.clock() - 86500
    const tree = (guid, seed_id) => ({
        guid,
        build_id: 20331,
        build_type: 19,
        status: 1,
        locate: { block_id: 101, anchor: guid },
        crop_info: { field_type: 3, seed_id, state: 1, state_start_time: start, water_max: 360, water_num: 0 },
    })
    const single = tree(5300, 58),
        multi = tree(5302, 88),
        dry = tree(5304, 58),
        broken = tree(5306, 88)
    for (const plot of [single, multi, dry, broken]) {
        source.home.builds.push(plot)
        initializePerennialPlant(tables, source, plot)
        if (plot !== dry) waterPerennialCrop(tables, source, plot, start, (n) => n - 1)
    }
    broken.crop_info.drop_result.reward.rewards.pop()
    single.crop_info.fruit_tree_exp = 7
    const ready = source.home.cropOutcomes[single.guid].ready
    const root = multi.crop_info
    root.state = 3
    root.state_start_time = root.state_finish_time
    root.state_finish_time += root.pre_cost_time
    root.grow_cost_time = 0
    root.fruit_grow_water_num = 60
    root.fruit_grow_finish_water_time = root.state_start_time
    frames.push(game.packet(6102, { home_builds: [single, multi, dry, broken] }))
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state, skipped } = captureState({ tables, game, capture, openId: 'fruit-copy', now: game.clock() })
    const field = (id) => state.home.builds.find((b) => b.guid === id)
    assert(skipped.some((s) => s.includes('5306')))
    assert(!field(5306).crop_info.seed_id)
    preparePerennialCrops(tables, state, game.clock())
    prepareFruitTreeStars(tables, state)
    assert.equal(field(5304).crop_info.state, 1)
    assert.equal(field(5300).crop_info.fruit_tree_exp, 7)
    assert.equal(field(5302).crop_info.fruit_grow_water_num, 60)
    assert.deepEqual(
        perennialHarvestPlan(tables, state, field(5302), root.state_finish_time).rewards,
        root.drop_result.reward.rewards,
    )
    assert(!cropRipe(tables, state, field(5300), ready - 1))
    const plan = perennialHarvestPlan(tables, state, field(5300), ready)
    assert.equal(plan.surprise, undefined)
    assert.deepEqual(plan.rewards, single.crop_info.drop_result.reward.rewards)
    const result = harvestField(tables, { state, now: ready, randomInt: (n) => n - 1 }, state.home, field(5300))
    assert.equal(result.reward.rewards[0].itemid, plan.rewards[0].itemid)
    assert.equal(state.home.cropOutcomes[5300].ready, ready + plan.pre)
    assert(!cropRipe(tables, state, field(5300), ready))
})

test('6102 import preserves annual crops without rerolling incomplete or conflicting results', (t) => {
    const f = petModelFixture('crop-copy')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.call('EnterGame', { open_id: 'crop-source' }, {})
    const at = game.clock() - 300
    const field = (guid, details) => ({
        guid,
        build_id: 20161,
        build_type: 15,
        status: 1,
        locate: { block_id: 101, anchor: guid },
        crop_info: {
            seed_id: 1,
            state: 2,
            state_start_time: at,
            state_finish_time: at + 300,
            grow_cost_time: 300,
            pre_cost_time: 600,
            water_pet: '111',
            is_player_water: true,
            ...details,
        },
    })
    const result = (build_guid, itemnum) => ({
        build_guid,
        drop_ids: [1210011],
        reward: {
            rewards: [
                { itemtype: 3, itemid: 400101, itemnum },
                { itemtype: 10, itemid: 1003, itemnum: 16 },
            ],
        },
    })
    const grown = field(5018, { drop_result: result(5018, 4) })
    const view = cropStagePresentation(tables, { home: { automation: { grown: { 5018: at } } } }, grown)
    assert.equal(view.crop_info.state, 3)
    frames.push(
        game.packet(6102, {
            home_builds: [
                field(5010, { drop_result: result(5010, 4) }),
                field(5012, {}),
                field(5014, { drop_result: result(5014, 400) }),
                field(5016, { state: 1, state_finish_time: 0, grow_cost_time: 0, pre_cost_time: 0 }),
                view,
                field(5020, { state: 3, drop_result: result(5020, 4) }),
            ],
        }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state, skipped } = captureState({ tables, game, capture, openId: 'crop-copy', now: game.clock() })
    const crop = (guid) => state.home.builds.find((b) => b.guid === guid)
    assert(!crop(5012).crop_info.seed_id && !crop(5014).crop_info.seed_id)
    for (const guid of [5012, 5014]) assert(skipped.some((text) => text.includes(String(guid))))
    assert.equal(crop(5016).crop_info.state, 1)
    assert.equal(crop(5010).crop_info.water_pet, '0')
    const rng = () => assert.fail('unexpected reroll')
    prepareCropOutcomes(tables, state, rng)
    assert.deepEqual(crop(5018).crop_info.drop_result, grown.crop_info.drop_result)
    assert.equal(state.home.cropOutcomes[5018].started, at)
    assert.equal(cropRipe(tables, state, crop(5018), at + 899), false)
    assert.equal(cropRipe(tables, state, crop(5018), at + 900), true)
    assert(!crop(5020).crop_info.seed_id)
    assert(skipped.some((text) => text.includes('5020')))
    assert.equal(cropRipe(tables, state, crop(5010), at + 899), false)
    const claim = () => harvestField(tables, { state, now: at + 900, randomInt: rng }, state.home, crop(5010))
    assert.deepEqual(
        claim().reward.rewards.map((r) => [r.itemid, r.itemnum]),
        [
            [400101, 4],
            [1003, 16],
        ],
    )
    assert.throws(claim, /empty/)
    assert(!state.home.cropOutcomes[5010])
})

test('6102 farm import keeps the latest unclaimed stock and 6157 pays only once', (t) => {
    const f = petModelFixture('farm-copy')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.call('EnterGame', { open_id: 'farm-source' }, {})
    const item = (itemid, itemnum) => ({ itemid, itemnum, itemtype: 3 })
    const house = (count) => ({
        guid: 5160,
        build_id: 20171,
        build_type: 16,
        status: 1,
        locate: { block_id: 101, anchor: 5160 },
        auto_info: {
            plant_pet: '999',
            water_target: 123,
            seeds: [{ ...item(310002, count), guid: '1111111' }, item(310001, 1)],
            crops: [
                item(400101, count),
                { itemtype: 10, itemid: 1003, itemnum: 6 },
                { itemtype: 10, itemid: 1, itemnum: 100 },
            ],
            got_crops: [item(400101, 99)],
        },
    })
    for (const count of [7, 3]) frames.push(game.packet(6102, { home_builds: [house(count)] }))
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state, skipped } = captureState({ tables, game, capture, openId: 'farm-copy', now: game.clock() })
    const stock = state.home.builds.find((b) => b.guid === 5160).auto_info
    assert.deepEqual(
        stock.seeds.map((s) => [s.itemid, s.itemnum]),
        [
            [310002, 3],
            [310001, 1],
        ],
    )
    const ids = new Set(state.player.sbag_infos.items.map((r) => r.guid))
    for (const s of stock.seeds) {
        assert(!ids.has(s.guid))
        assert.notEqual(s.guid, '1111111')
        ids.add(s.guid)
    }
    assert.equal(stock.plant_pet, '0')
    assert.equal(stock.water_target, 0)
    assert.deepEqual(stock.got_crops, [])
    assert(skipped.some((s) => s.includes('农舍 5160')))
    const claim = () => claimFarmStorage({ tables, state, now: game.clock() }, 5160)
    const first = claim()
    assert.equal(first.home_exp, 6)
    assert.deepEqual(
        first.reward.rewards.map((r) => [r.itemid, r.itemnum]),
        [
            [400101, 3],
            [1003, 6],
        ],
    )
    assert.deepEqual(claim().reward.rewards, [])
})
