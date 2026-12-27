import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { managePets } from '../src/roster-draft.js'
import { indexRoster } from '../src/roster-index.js'
import { settleProductionWork } from '../src/production-work.js'
import { productionSeconds } from '../src/production-time.js'

test('indexed production keeps unrelated pets shared and advances the exact worker balance', () => {
    const t = new Tables(configuration().tables)
    const start = 1800000000,
        recipe = t.find('products', 302001)
    const build = { guid: 1, build_id: 10000, build_type: 2, status: 4, locate: {}, station_pet_guid: '313' }
    const state = {
        home: { builds: [build], productionJobs: {}, technology: { levels: {} } },
        pets: [],
        player: { basic_info: { id: 17 } },
    }
    let reads = 0
    const rows = new Map()
    for (let i = 1; i <= 313; i++) {
        const guid = String(i),
            value = Object.freeze({
                get guid() {
                    reads++
                    return guid
                },
                config_id: 500001,
                work_status: i === 313 ? 2 : 0,
                work_build: i === 313 ? 1 : 0,
                satiety_val: 60,
                talent_id: [],
                labor_infos: [{ labor_id: 2, labor_grade: 1 }],
            })
        state.pets.push(value)
        rows.set(guid, { value, ordinal: i - 1 })
    }
    const original = Object.freeze(state.pets)
    indexRoster({ value: original, rows })
    const seconds = productionSeconds(t, state, build, recipe)
    state.home.productionJobs[1] = [
        { guid: 1, productId: 302001, count: 3, claimed: 0, start, seconds, costs: [], rewards: [] },
    ]
    const policy = configuration().productionWorkPolicy
    const close = managePets(state, structuredClone)
    reads = 0
    settleProductionWork(t, state, start, policy)
    settleProductionWork(t, state, start + 1, policy)
    close()

    assert.equal(seconds, 2)
    assert(reads < 40, 'settlement should only read indexed worker identities')
    assert.equal(state.pets.length, original.length)
    assert.strictEqual(state.pets[0], original[0])
    assert.equal(state.pets.at(-1).satiety_val, 59)
    assert.equal(original.at(-1).satiety_val, 60)
    assert.deepEqual(state.home.productionWork.jobs[1].progress, { n: '1', d: '2' })
    assert.deepEqual(state.home.productionWork.pets['313'].balance, { n: '119', d: '2' })
})
