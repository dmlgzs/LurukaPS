import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { claimFarmStorage } from '../src/farm-storage.js'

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
