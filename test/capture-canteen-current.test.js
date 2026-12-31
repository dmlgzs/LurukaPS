import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

test('6102 capture retains the last whole dishes, without replaying a serving or duplicating food', (t) => {
    const f = petModelFixture('canteen-capture')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.call('EnterGame', { open_id: 'canteen-source' }, {})
    const stock = (guid, food_value, itemnum) => ({
        guid,
        build_type: 6,
        build_id: 10011,
        status: 1,
        locate: { block_id: 101, anchor: guid },
        pet_canteen: {
            food_value,
            foods: [{ itemtype: 3, itemid: 306000, itemnum }],
            pets: [{ pet_guid: '123', last_time: 100, finish_time: 101, food_id: 306000 }],
        },
    })
    frames.push(
        game.packet(6102, { home_builds: [stock(5126, 5, 5)] }),
        game.packet(6102, { home_builds: [stock(5126, 3, 3), stock(5127, 10, 2)] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state, skipped } = captureState({ tables, game, capture, openId: 'canteen-copy', now: game.clock() })
    const table = (guid) => state.home.builds.find((row) => row.guid === guid).pet_canteen
    assert.equal(table(5126).food_value, 3)
    assert.deepEqual(table(5126).foods, [{ itemtype: 3, itemid: 306000, itemnum: 3 }])
    assert.deepEqual(table(5126).pets, [])
    assert(!table(5127)?.foods?.length)
    assert(skipped.some((label) => label.includes('餐桌 5127')))
    assert.equal(state.home.canteenFoodAdditions, undefined)
})
