import assert from 'node:assert/strict'
import test from 'node:test'
import { canteenFoodScore, rebaseCanteenFoodValues } from '../src/canteen-food-ledger.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { Game } from '../src/game.js'
import { Tables } from '../src/player.js'
import { planProductionFeeding } from '../src/production-work-food.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    [small, large] = [306000, 9002901],
    score = (id) => canteenFoodScore(tables, id)
const stocked = (foods, food_value) => ({
    guid: 19,
    build_id: 10011,
    build_type: 6,
    status: 1,
    locate: { block_id: 101, anchor: 7536681, direction: 0 },
    pet_canteen: {
        pets: [],
        food_value,
        foods: foods.map(([itemid, itemnum]) => ({ itemid, itemnum, itemtype: 3 })),
        food_extra_ids: [7],
        food_extra_values: [9],
    },
})
function open(build) {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, {
            productionWorkPolicy: config.productionWorkPolicy,
            homeAutomationPolicy: config.homeAutomationPolicy,
        })
    let session = {},
        seq = 1
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    const enter = () => {
        session = {}
        return call('EnterGame', { open_id: 'canteen-value' })
    }
    enter()
    store.transact(session.id, 0, (state) => {
        state.world.map_id = 701
        state.home.builds.push(build)
        state.home.inventory.push({ build_id: 10011, total_num: 1, used_num: 1, unlock: true })
    })
    const move = (itemid, itemnum, operate_type) =>
        call('AddPetFood', { build_guid: 19, operate_type, items: [{ itemid, itemnum, itemtype: 3 }] })
    return {
        store,
        enter,
        move,
        state: () => store.load(session.id).state,
        canteen: () => store.load(session.id).state.home.builds.find((row) => row.guid === 19).pet_canteen,
    }
}

test('a total saved under older food values is derived anew at login, and the canteen works again', (t) => {
    const warnings = t.mock.method(console, 'warn', () => {}),
        // The larger dish used to give half of what the current table says.
        old = 32 * Math.floor(score(large) / 2) + 5 * score(small),
        current = 32 * score(large) + 5 * score(small),
        f = open(
            stocked(
                [
                    [large, 32],
                    [small, 5],
                ],
                old,
            ),
        )
    try {
        assert.notEqual(old, current)
        const mismatch = (error) => error.code === ErrorCode.GameConfig && /whole dishes/.test(error.message)
        assert.throws(() => f.move(small, 1, 0), mismatch)
        assert.throws(() => planProductionFeeding(tables, f.state(), { balance: 0, budget: 10, cap: 100 }), mismatch)

        const before = f.canteen()
        f.enter()
        assert.deepEqual(f.canteen(), { ...before, food_value: current }, 'only the total changes')
        const notices = () => warnings.mock.calls.filter((call) => String(call.arguments[0]).startsWith('[canteen]'))
        assert.equal(notices().length, 1)
        assert.match(notices()[0].arguments[0], new RegExp(`"saved":${old},"current":${current}`))

        assert(planProductionFeeding(tables, f.state(), { balance: 0, budget: 10, cap: 100 }).satisfied)
        f.move(small, 1, 0)
        assert.equal(f.canteen().food_value, current - score(small))
        // A total that already fits is left alone.
        const revision = f.state().homeRevision
        assert.equal(rebaseCanteenFoodValues(tables, f.state()), false)
        f.enter()
        assert.equal(notices().length, 1)
        assert.equal(f.canteen().food_value, current - score(small))
        assert(f.state().homeRevision >= revision)
    } finally {
        f.store.close()
    }
})

test('a malformed list of dishes is not repaired by guessing', () => {
    const cases = [
        stocked([[large, 0]], 7),
        stocked([[large, -1]], 7),
        stocked([[999999999, 1]], 7),
        stocked(
            [
                [large, 1],
                [large, 2],
            ],
            7,
        ),
        stocked([[large, 1]], -1),
        stocked([[large, 1]], 'x'),
        stocked([], 7),
        { guid: 20, build_type: 1 },
    ]
    const state = { home: { builds: cases } },
        before = structuredClone(state)
    assert.equal(rebaseCanteenFoodValues(tables, state), false)
    assert.deepEqual(state, before)
    assert.equal(rebaseCanteenFoodValues(tables, {}), false)
})

test('more food than fits after a table change can be taken out, but nothing can be added', () => {
    const capacity = tables.find('home_building', 10011).trough + tables.find('home_level', 1).table_food_max,
        count = Math.ceil(capacity / score(large)) + 2,
        f = open(stocked([[large, count]], count * score(large)))
    try {
        assert(count * score(large) > capacity)
        f.move(large, 1, 0)
        assert.equal(f.canteen().food_value, (count - 1) * score(large))
        const full = (error) => error.code === ErrorCode.HomeFoodOver
        assert.throws(() => f.move(large, 1, 1), full)
        assert.equal(f.canteen().foods[0].itemnum, count - 1)
    } finally {
        f.store.close()
    }
})
