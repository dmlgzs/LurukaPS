import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { grantRewards } from '../src/rewards.js'
import { homeCondition } from '../src/home-grid.js'

const tables = new Tables(configuration().tables)
const recipes = tables.get('products').filter((row) => /^12081#/.test(row.unlockCondition))

test('a recipe opens with its formula item', { skip: !recipes.length && 'the loaded tables have none' }, () => {
    const state = seedPlayer(tables, 1, 'formula')
    for (const { id, unlockCondition } of recipes)
        assert.equal(homeCondition(unlockCondition, state), false, String(id))
    const formulas = new Set(recipes.map((row) => Number(row.unlockCondition.split('#')[2])))
    for (const itemid of formulas) grantRewards(tables, state, [{ itemtype: 3, itemid, itemnum: 1 }])
    for (const { id, unlockCondition } of recipes) assert.equal(homeCondition(unlockCondition, state), true, String(id))
})
