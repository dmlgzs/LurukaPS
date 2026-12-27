import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { indexRoster } from '../src/roster-index.js'
import { farmWorkCandidates } from '../src/farm-work-context.js'
import { gridAnchor } from '../src/home-grid.js'

test('farm dispatch skips ordinary buildings and reuses the roster index without changing the worker', () => {
    const t = new Tables(configuration().tables)
    const house = {
        guid: 20,
        build_id: 20171,
        status: 1,
        auto_info: { water_pet: '313' },
        locate: { block_id: 101, anchor: gridAnchor(1, 1) },
    }
    const state = {
        home: {
            builds: [
                house,
                ...Array.from({ length: 18 }, (_, i) => ({
                    guid: 30 + i,
                    locate: { block_id: 101, anchor: gridAnchor(3 + i, 1) },
                    status: 1,
                })),
            ],
        },
        pets: [],
    }
    let reads = 0
    state.pets = Array.from({ length: 313 }, (_, i) => ({
        get guid() {
            reads++
            return String(i + 1)
        },
        work_status: 5,
        capacity_id: 1002,
        work_build: 20,
        labor_infos: [{ labor_id: 6, labor_grade: 1 }],
    }))
    const rows = farmWorkCandidates(t, state, state.home.builds[1], 'water_pet')

    assert.equal(rows.length, 1)
    assert.equal(rows[0].pet, state.pets.at(-1))
    assert.equal(reads, 313)
    const index = new Map(state.pets.map((value) => [value.guid, { value }]))
    indexRoster({ value: state.pets, rows: index })
    reads = 0
    const selected = farmWorkCandidates(t, state, state.home.builds[1], 'water_pet')
    assert.equal(selected[0].pet, rows[0].pet)
    assert.equal(reads, 0)
    house.auto_info.block_id = 102
    assert.equal(farmWorkCandidates(t, state, state.home.builds[1], 'water_pet').length, 0)
    assert.equal(reads, 0)
})
