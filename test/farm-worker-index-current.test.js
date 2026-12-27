import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { indexRoster } from '../src/roster-index.js'
import { farmWorkCandidates } from '../src/farm-work-context.js'
import { gridAnchor } from '../src/home-grid.js'
import { reconcileFreeStations } from '../src/home-free-station.js'
import { managePets, petView } from '../src/roster-draft.js'

test('free dispatch resolves only hub workers, reuses a released pet and breaks ties by roster order', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables)
    const make = (guid, extra = {}) =>
        Object.freeze({
            guid,
            config_id: 500001,
            type: 1,
            work_status: 7,
            lv: 20,
            labor_infos: [{ labor_id: 3, labor_grade: 20 }],
            ...extra,
        })
    const rows = [make('1'), make('2', { work_status: 1, work_build: 5 }), make('3')]
    const pets = Object.freeze(rows)
    indexRoster({ value: pets, rows: new Map(rows.map((value, ordinal) => [value.guid, { value, ordinal }])) })
    const builds = [
        { guid: 5, build_type: 2, build_id: 10000, locate: {}, status: 1, station_pet_guid: '2' },
        { guid: 6, build_type: 24, build_id: 130011, locate: {}, status: 1, station_pet_guid: '0' },
    ]
    const state = { pets, home: { stationPets: ['3', '2'], builds, automation: { free: { 5: '2' } } } }
    managePets(state, structuredClone)
    assert(reconcileFreeStations(tables, state, 1800000000, cfg.homeAutomationPolicy))
    assert.equal(builds[0].station_pet_guid, '0')
    assert.equal(builds[1].station_pet_guid, '2')
    assert.deepEqual(state.home.automation.free, { 6: '2' })
    assert.equal(petView(state)[1].work_build, 6)
    assert.equal(pets[1].work_build, 5)
    assert.equal(petView(state)[0], pets[0])
    assert.equal(petView(state)[2], pets[2])
})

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
