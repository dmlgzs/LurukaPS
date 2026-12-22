import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantGachaAcquisition } from '../src/gacha-acquisition.js'
import { grantRewards } from '../src/rewards.js'

test('only new blue gacha souls start unlocked; duplicate draws preserve manual locks', (t) => {
    const f = petModelFixture('gacha-soul-lock')
    t.after(() => f.store.close())
    const state = f.state(),
        bag = state.player.soulessence_infos.soulessences
    for (const [rarity, expectedLock] of [
        [2, false],
        [3, true],
        [4, true],
    ]) {
        const id = f.tables.get('soulessence').find((row) => row.rarity === rarity).id
        const item = { itemtype: 9, itemid: id, itemnum: 1 }
        grantRewards(f.tables, state, [item])
        const ordinary = bag.at(-1)
        grantGachaAcquisition(f.tables, state, item)
        const first = bag.at(-1)
        assert.equal(first.lock, expectedLock)
        first.lock = !expectedLock
        grantGachaAcquisition(f.tables, state, item)
        assert.notEqual(bag.at(-1).guid, first.guid)
        assert.equal(bag.at(-1).lock, expectedLock)
        assert.equal(first.lock, !expectedLock)
        assert.equal(ordinary.lock, true)
    }
})
