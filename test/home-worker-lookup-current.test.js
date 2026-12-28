import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { laborWorkers } from '../src/home-labor-satiety.js'
import { settleHomeAutomation } from '../src/home-automation.js'
import { indexRoster } from '../src/roster-index.js'

test('timed home workers use only assigned identities and see replacement rows on the next pass', () => {
    const t = new Tables(configuration().tables)
    const start = 1800000000
    let reads = 0
    const state = {
        home: {
            builds: [
                {
                    guid: 20,
                    status: 1,
                    build_id: 20171,
                    locate: { block_id: 101 },
                    auto_info: { plant_pet: '313', water_pet: '312', harvest_pet: '311', seeds: [], crops: [] },
                },
            ],
            technology: { levels: {} },
            ranches: {},
            nextBuildGuid: 21,
        },
        pets: [],
        player: { basic_info: { id: 17 } },
    }
    const rows = new Map()
    for (let i = 1; i <= 313; i++) {
        const guid = String(i),
            value = {
                get guid() {
                    reads++
                    return guid
                },
                config_id: 500001,
                satiety_val: 60,
                talent_id: [],
                work_status: i >= 311 ? 5 : 0,
                work_build: i >= 311 ? 20 : 0,
                capacity_id: i >= 311 ? 1314 - i : 0,
            }
        state.pets.push(value)
        rows.set(guid, { value, ordinal: i - 1 })
    }
    indexRoster({ value: state.pets, rows })
    const policy = configuration().homeAutomationPolicy
    state.home.automation = {
        version: 1,
        emptyMode: policy.satiety.empty,
        refillAt: policy.satiety.refillAt,
        treeFrom: start,
        labor: Object.fromEntries(
            state.pets.slice(-3).map((p) => [p.guid, { key: '5:20:' + p.capacity_id, from: start, paused: false }]),
        ),
        farm: { from: start, next: {} },
        nextAt: start + 720,
    }
    reads = 0
    const result = settleHomeAutomation(t, state, start, () => 0, policy)

    assert.equal(result.petChanged, false)
    assert.equal(state.home.automation.nextAt, start + 1)
    assert(reads < 40, 'a stable pass must not scan the pet roster')
    assert.equal(laborWorkers(t, state).size, 3)
    state.pets = state.pets.slice()
    state.pets[312] = { ...state.pets[312], work_status: 0 }
    assert.equal(laborWorkers(t, state).size, 2)
    state.pets[312] = { ...state.pets[312], work_status: 5 }
    assert.equal(laborWorkers(t, state).get('313').pet, state.pets[312])
})
