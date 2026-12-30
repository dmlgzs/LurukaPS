import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { grantRewards } from '../src/rewards.js'
import { planSoulStar } from '../src/soul-star.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables)
const GRADE_ITEM = 100010

function fixture() {
    const state = seedPlayer(tables, 1, 'f064-soul-star')
    grantRewards(tables, state, [{ itemtype: 9, itemid: 10044, itemnum: 1 }])
    const target = state.player.soulessence_infos.soulessences[0]
    const configured = tables.find('soulessence', target.id)
    assert(configured)
    const stub = (gradeItem) => ({
        get: (name) => tables.get(name),
        find: (name, id) =>
            name === 'soulessence' && id === target.id ? { ...configured, gradeItem } : tables.find(name, id),
    })
    return { state, target, stub }
}

test('item_num is charged as the configured star material and adds contribution', () => {
    const f = fixture()
    const plan = planSoulStar(f.stub(GRADE_ITEM), f.state, { guid: f.target.guid, item_num: 2 })
    assert.deepEqual([...plan.costs], [[GRADE_ITEM, 2]])
    assert.equal(plan.advance, f.target.advance + 2)
})

test('item_num merges with an explicit cost_items line of the same material', () => {
    const f = fixture()
    const plan = planSoulStar(f.stub(GRADE_ITEM), f.state, {
        guid: f.target.guid,
        item_num: 2,
        cost_items: [{ id: GRADE_ITEM, num: 1 }],
    })
    assert.deepEqual([...plan.costs], [[GRADE_ITEM, 3]])
    assert.equal(plan.advance, f.target.advance + 3)
})

test('item_num without a configured star material is an explicit configuration error', () => {
    const f = fixture()
    assert.throws(
        () => planSoulStar(f.stub(0), f.state, { guid: f.target.guid, item_num: 1 }),
        (e) => e.code === ErrorCode.SoulEssenceStarNotItem,
    )
})

test('use_unlock can never bypass the lock rules', () => {
    const f = fixture()
    assert.throws(
        () => planSoulStar(f.stub(GRADE_ITEM), f.state, { guid: f.target.guid, use_unlock: true }),
        (e) => e.code === ErrorCode.SoulEssenceCostLock,
    )
})

test('item_num plus cost_items cannot overflow the material count', () => {
    const f = fixture()
    assert.throws(
        () =>
            planSoulStar(f.stub(GRADE_ITEM), f.state, {
                guid: f.target.guid,
                item_num: 2,
                cost_items: [{ id: GRADE_ITEM, num: 0xffffffff }],
            }),
        (e) => /overflow/.test(e.message),
    )
})
