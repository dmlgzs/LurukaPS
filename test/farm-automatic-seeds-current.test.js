import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { advanceFarm } from '../src/farm-automation.js'
import { planCropHarvest } from '../src/crop-rewards.js'
import { cropOption } from '../src/farm-storage.js'
import { findFarmSeedIndex } from '../src/farm-seed-identities.js'

const tables = new Tables(configuration().tables)
const start = 1800000000
function farm(seedCount, fields) {
    const auto_info = {
        plant_pet: '11',
        harvest_pet: '12',
        crops: [],
        seeds: Array.from({ length: seedCount }, (_, i) => ({
            guid: String(100 + i),
            itemtype: 3,
            itemid: i ? 310002 + i : 310001,
            itemnum: 1,
        })),
    }
    const house = { guid: 20, build_id: 20171, status: 1, locate: { block_id: 101 }, auto_info }
    const state = {
        nextItemGuid: '200',
        player: { sbag_infos: { items: [] } },
        pets: [1001, 1003].map((capacity_id, i) => ({
            guid: String(11 + i),
            work_build: 20,
            work_status: 5,
            capacity_id,
            satiety_val: 60,
            talent_id: [],
            labor_infos: [{ labor_id: 5, labor_grade: 1 }],
        })),
        home: {
            builds: [house],
            technology: { levels: {} },
            level: 40,
            cropOptions: cropOption.receiveSeeds,
            cropOutcomes: {},
        },
    }
    for (const [i, seed_id] of fields.entries()) {
        const guid = 30 + i,
            crop_info = { field_type: 1, water_max: 360, water_num: 360 }
        if (seed_id) {
            Object.assign(crop_info, {
                state: 2,
                seed_id,
                state_start_time: start - 899,
                state_finish_time: start - 599,
                pre_cost_time: 600,
            })
            const plan = planCropHarvest(tables, state, seed_id, 1, () => 0)
            assert.equal(plan.branch, 'upgrade')
            state.home.cropOutcomes[guid] = plan
        }
        state.home.builds.push({ guid, build_id: 20161, locate: { block_id: 101 }, status: 1, crop_info })
    }
    return state
}
function run(state, seconds, ledger = { from: start, next: {} }) {
    return advanceFarm(tables, state, ledger, start + seconds, (n) => n - 1, 10).ledger
}
test('offline sowing immediately frees a full box slot for a higher-star seed in the same pass', () => {
    const state = farm(12, [0, 1]),
        split = structuredClone(state)
    run(state, 1)
    run(split, 1, run(split, 0))
    const planted = state.home.builds[1].crop_info
    assert.equal(planted.state, 1)
    assert(planted.water_num < planted.water_max)
    const box = state.home.builds[0].auto_info
    assert.equal(split.home.builds[0].auto_info.seeds.at(-1).itemid, 310002)
    assert.deepEqual(box, split.home.builds[0].auto_info)
    assert.equal(box.seeds.length, 12)
    assert(!box.crops.some((r) => r.itemid === 310002))
})
test('offline seed returns keep distinct drag identities even after the bag counter exceeds uint32', () => {
    const state = farm(0, [1, 6])
    // No planting while the two different returned stacks accumulate.
    state.home.builds[0].auto_info.plant_pet = '0'
    state.nextItemGuid = '4294967297'
    state.player.sbag_infos.items.push({ guid: '1' })
    run(state, 6)
    const seeds = state.home.builds[0].auto_info.seeds
    assert.deepEqual(
        seeds.map((row) => row.itemid),
        [310002, 310007],
    )
    assert.equal(new Set(seeds.map((row) => row.guid)).size, 2)
    for (const [i, row] of seeds.entries()) assert.equal(findFarmSeedIndex(seeds, Number(row.guid)), i)
    assert.equal(state.nextItemGuid, '4294967297')
})
