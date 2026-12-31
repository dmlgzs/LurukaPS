import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'
import { sealProductionBonuses } from '../src/production-bonus.js'
import { ensureHomeCanteens, ensureHomeFarmHouses } from '../src/home.js'
import { gridAnchor } from '../src/home-grid.js'
import { farmHarvestProgressValue } from '../src/farm-harvest-progress.js'
import { retimeCollections, settleCollections } from '../src/home-collection.js'
import { settleHomeAutomation } from '../src/home-automation.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { committedPlayer } from './helpers/committed-player.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base),
    HOME = Number(tables.get('game').find((row) => row.title === 'HOME_ID').value),
    WHEAT = 310001,
    stationOf = (type) => tables.get('home_building_production').find((row) => row.type === type),
    SMELTER = stationOf(5),
    LUMBER = tables.get('home_building_homecollection').find((row) => row.groupId === 13001)

function fixture({
    pets = {},
    food = 0,
    seeds = 0,
    builds = [],
    fields = 3,
    technology = {},
    legacyPause = false,
} = {}) {
    let now = 1800000000,
        seq = 1,
        roll = 9999
    const store = new Store(':memory:', { layoutVersion: 5 }),
        rng = (min, max) => (max === undefined ? Math.min(roll, min - 1) : min + Math.min(roll, max - min - 1)),
        game = new Game(protocol, store, tables, {
            clock: () => now,
            rng,
            productionWorkPolicy: config.productionWorkPolicy,
            homeAutomationPolicy: legacyPause
                ? {
                      ...config.homeAutomationPolicy,
                      satiety: { ...config.homeAutomationPolicy.satiety, empty: 'pause-until-food' },
                  }
                : config.homeAutomationPolicy,
        })
    let session = {}
    const decode = (packets) =>
        packets.map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return decode(
            game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            }),
        )
    }
    call('EnterGame', { open_id: 'home-automation' })
    const id = session.id,
        guids = {}
    const edit = (fn) => store.transact(id, 0, fn)
    edit((s) => {
        s.world.map_id = HOME
        s.player.basic_info.lv = 30
        s.home.level = 30
        s.tasks = []
        s.taskRecords = tables
            .get('task')
            .filter((row) => row.type === 1)
            .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        delete s.pendingTaskScene
        delete s.pendingTaskStorySync
        s.home.builds.push({
            guid: 20,
            build_id: 20171,
            build_type: 16,
            status: 1,
            locate: { block_id: 101, anchor: gridAnchor(-50, -10), direction: 0 },
        })
        for (let i = 0; i < fields; i++)
            s.home.builds.push({
                guid: 100 + i,
                build_id: 20161,
                build_type: 15,
                status: 1,
                locate: { block_id: 102, anchor: gridAnchor(-50 + i * 2, 10), direction: 0 },
                crop_info: { field_type: 1, water_num: 360, water_max: 360 },
            })
        const table = tables
            .get('home_building')
            .find((row) =>
                tables.get('home_building_group').some((group) => group.groupId === row.groupId && group.type === 6),
            )
        s.home.builds.push({
            guid: 30,
            build_id: table.id,
            build_type: 6,
            status: 1,
            locate: { block_id: 101, anchor: gridAnchor(-40, -10), direction: 0 },
        })
        s.home.builds.push(...builds.map((build) => structuredClone(build)))
        ensureHomeFarmHouses(tables, s)
        ensureHomeCanteens(tables, s)
        const names = Object.keys(pets)
        for (const name of names) {
            const before = new Set(s.pets.map((pet) => pet.guid))
            grantRewards(tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }])
            const pet = s.pets.find((row) => !before.has(row.guid))
            guids[name] = pet.guid
            Object.assign(pet, {
                work_status: 7,
                work_build: 0,
                capacity_id: 0,
                hero_id: '0',
                talent_id: [],
                satiety_val: 100,
                labor_infos: [{ labor_id: 1, labor_grade: 1 }],
                ...pets[name],
            })
        }
        s.home.stationPets = names.map((name) => guids[name])
        s.home.technology.levels ??= {}
        for (const [type, level] of Object.entries(technology)) s.home.technology.levels[type] = { level }
        if (seeds) grantRewards(tables, s, [{ itemtype: 3, itemid: WHEAT, itemnum: seeds }])
        if (food) {
            const table = s.home.builds.find((build) => build.guid === 30)
            table.pet_canteen.foods = [{ itemtype: 3, itemid: 306000, itemnum: food }]
            table.pet_canteen.food_value = food
        }
    })
    const state = () => store.load(id).state,
        build = (guid) => state().home.builds.find((row) => row.guid === guid),
        pet = (name) => state().pets.find((row) => row.guid === guids[name])
    return {
        store,
        call,
        edit,
        state,
        build,
        pet,
        game,
        guids,
        now: () => now,
        wait: (n) => (now += n),
        tick: () => decode(game.tick(id, session)),
        disconnect: () => game.closeFoodSession(session, now),
        luck: (value) => (roll = value),
        relogin: () => {
            session = {}
            return call('EnterGame', { open_id: 'home-automation' })
        },
        farmers: () => {
            for (const [work_type, name] of [
                [1001, 'plant'],
                [1002, 'water'],
                [1003, 'harvest'],
            ])
                call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: guids[name], work_type })
        },
        stock: () => call('QuickOperateSeedStore', { build_guid: 20, items: [seed(seeds)] }),
        close: () => store.close(),
    }
}
const seed = (itemnum) => ({ itemtype: 3, itemid: WHEAT, itemnum })
const farmers = {
    plant: { labor_infos: [{ labor_id: 5, labor_grade: 1 }] },
    water: { labor_infos: [{ labor_id: 6, labor_grade: 1 }] },
    harvest: { labor_infos: [{ labor_id: 5, labor_grade: 1 }] },
}
const smelter = {
    guid: 200,
    build_id: SMELTER.id,
    build_type: 2,
    status: 1,
    locate: { block_id: 101, anchor: gridAnchor(-30, -10), direction: 0 },
}
const total = (items, id) =>
    (items ?? []).filter((item) => item.itemid === id).reduce((sum, item) => sum + item.itemnum, 0)
const lastHome = (packets) => packets.findLast((p) => p.id === 6102)?.data
test('6118 confirms removal before the empty 6102 snapshot for a worker-sown field', (t) => {
    const f = fixture({ seeds: 2, fields: 1, pets: { plant: farmers.plant } })
    t.after(() => f.close())
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
    f.stock()
    const plant = f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: 0 }] })
    assert.deepEqual(
        plant.filter((p) => [6115, 6102].includes(p.id)).map((p) => p.id),
        [6102, 6115],
    )
    assert.equal(f.build(100).crop_info.seed_id, 1)
    const crop = lastHome(plant).home_builds.find((b) => b.guid === 100).crop_info
    assert.equal(crop.main_build_guid, 100)
    assert.deepEqual(crop.follower_build_guids, [])
    assert.equal(f.build(100).crop_info.main_build_guid, undefined)
    const frames = f.call('FieldUnplant', { u32: 100 })
    assert.deepEqual(
        frames.filter((p) => [6118, 6102].includes(p.id)).map((p) => p.id),
        [6118, 6102],
    )
    const empty = lastHome(frames).home_builds.find((b) => b.guid === 100).crop_info
    assert(!empty.seed_id)
    assert(!empty.main_build_guid)
    assert(!f.build(100).crop_info.seed_id)
    assert.throws(() => f.call('FieldUnplant', { u32: 100 }), { code: ErrorCode.HomeFieldNoCrop })
})

test('fixed plots stay fixed after uprooting and an offline sowing and harvest cycle', (t) => {
    const f = fixture({ pets: farmers, seeds: 1, fields: 1 })
    t.after(() => f.close())
    f.edit((s) => {
        s.home.builds.find((b) => b.guid === 100).crop_info.is_fixed = true
        grantRewards(tables, s, [{ itemtype: 3, itemid: WHEAT, itemnum: 1 }])
    })
    f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: WHEAT }] })
    const empty = lastHome(f.call('FieldUnplant', { u32: 100 })).home_builds.find((b) => b.guid === 100).crop_info
    assert.equal(empty.is_fixed, true)
    assert(!empty.seed_id)
    f.farmers()
    f.stock()
    f.disconnect()
    f.wait(1200)
    f.relogin()
    assert.equal(total(f.build(20).auto_info.crops, 400101), 4)
    const plot = f.build(100)
    assert.equal(plot.crop_info.is_fixed, true)
    assert(!plot.crop_info.seed_id)
    assert.throws(
        () =>
            f.call('FieldReplant', {
                main_build: { guid: 100, locate: { ...plot.locate, anchor: gridAnchor(-40, 10) } },
            }),
        { code: ErrorCode.FixedFieldCanNotMove },
    )
})

test('6118 protects only the uprooted cell against worker requests until the exact deadline', (t) => {
    const f = fixture({ seeds: 3, fields: 2, pets: { plant: farmers.plant, other: farmers.plant } })
    t.after(() => f.close())
    const worker = (pet_guid) => f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid })
    const plant = (...guids) =>
        f.call('FieldPlant', { is_pet: true, plant_info: guids.map((build_guid) => ({ build_guid, seed_id: 0 })) })
    worker(f.guids.plant)
    f.stock()
    const left = () => total(f.build(20).auto_info.seeds, WHEAT)
    plant(100)
    f.call('FieldUnplant', { u32: 100 })
    const deadline = f.now() + 60
    f.store.flushPending()
    const saved = committedPlayer(f.store, f.state().player.basic_info.id).persisted
    assert.equal(saved.home.petPlantAfter[100], deadline)
    f.wait(1)
    worker(f.guids.other)
    plant(100, 101)
    assert(!f.build(100).crop_info.seed_id)
    assert.equal(f.build(101).crop_info.seed_id, 1)
    assert.equal(left(), 1)
    f.wait(58)
    plant(100)
    assert(!f.build(100).crop_info.seed_id)
    assert.equal(left(), 1)
    f.wait(1)
    plant(100)
    assert.equal(f.build(100).crop_info.state_start_time, deadline)
    assert.equal(left(), 0)
})

test('offline sowing honors 6118 across login and does not backdate planting', (t) => {
    const f = fixture({ seeds: 2, fields: 1, pets: { plant: farmers.plant } })
    t.after(() => f.close())
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
    f.stock()
    f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: 0 }] })
    f.call('FieldUnplant', { u32: 100 })
    const deadline = f.now() + 60
    f.wait(59)
    f.relogin()
    assert(!f.build(100).crop_info.seed_id)
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 1)
    f.wait(11)
    f.relogin()
    assert.equal(f.build(100).crop_info.state_start_time, deadline)
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 0)
})

function orchardField(guid, x = 0, z = 0) {
    const type = tables.find('home_fieldtype', 3)
    return {
        guid,
        build_id: type.homeBuildingId,
        build_type: 15,
        status: 1,
        locate: { block_id: 102, anchor: gridAnchor(-50 + x * 2, 10 + z * 2), direction: 0 },
        crop_info: { field_type: type.id, water_num: type.waterMax, water_max: type.waterMax },
    }
}

test('a swing over mixed crops harvests the ripe ones and ignores the rest', () => {
    const f = fixture({ seeds: 2 })
    try {
        f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: WHEAT }] })
        f.call('FieldWater', { build_guid: 100 })
        f.wait(900)
        f.call('FieldPlant', { plant_info: [{ build_guid: 101, seed_id: WHEAT }] })
        // Ripe, freshly planted and empty fields in one attack.
        const reply = f.call('FieldHarvestList', { build_guids: [100, 101, 102] }).find((p) => p.id === 6119).data
        assert.deepEqual(
            reply.results.map((row) => row.build_guid),
            [100],
        )
        assert(!f.build(100).crop_info.seed_id)
        assert.equal(f.build(101).crop_info.seed_id, 1)
        const again = f.call('FieldHarvestList', { build_guids: [101, 102] }).find((p) => p.id === 6119)
        assert.equal((again.data.results ?? []).length, 0)
        assert.throws(
            () => f.call('FieldHarvest', { build_guid: 101 }),
            (error) => error.code === ErrorCode.HomeFieldHarvestTimeLimit,
        )
    } finally {
        f.close()
    }
})

test('a finished growth stage is published as the pre-harvest stage while the crop ripens', () => {
    const f = fixture({ seeds: 1 })
    try {
        f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: WHEAT }] })
        f.call('FieldWater', { build_guid: 100 })
        const crop = f.build(100).crop_info,
            wire = (packets) => lastHome(packets)?.home_builds.find((row) => row.guid === 100).crop_info
        f.wait(crop.grow_cost_time - 1)
        assert.equal(wire(f.tick()), undefined)
        f.wait(1)
        const shown = wire(f.tick())
        assert.equal(shown.state, 3)
        assert.equal(shown.state_finish_time, crop.state_finish_time + crop.pre_cost_time)
        assert.equal(shown.main_build_guid, 100)
        assert.equal(f.build(100).crop_info.main_build_guid, undefined)
        // Only the presentation changes; harvesting keeps its own clock.
        assert.equal(f.build(100).crop_info.state, 2)
        f.wait(crop.pre_cost_time)
        f.call('FieldHarvest', { build_guid: 100 })
        assert(!f.build(100).crop_info.seed_id)
    } finally {
        f.close()
    }
})

test('first fruit growth publishes state 3 and keeps it on subsequent watering deltas without rerolling', () => {
    const f = fixture({ fields: 0, builds: [orchardField(100)] })
    try {
        const item = tables.get('common_item').find((r) => r.type === 310 && r.subId === 88)
        const wire = (packets) => lastHome(packets)?.home_builds.find((row) => row.guid === 100)?.crop_info
        const water = () => f.call('FieldWater', { build_guid: 100 })
        f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: item.id, itemnum: 1 }]))
        f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: item.id }] })
        water()
        f.call('WaterFinish', { build_guid: 100 })
        const original = structuredClone(f.state().home.cropOutcomes[100])
        f.wait(original.grow - 1)
        assert.throws(water, /does not need watering/)
        f.wait(1)
        const shown = wire(f.tick())
        assert.equal(shown.state, 3)
        assert.equal(shown.state_finish_time, original.ready)
        const [interval, amount] = tables.find('home_seeds', 88).needWaterCycle.split('|').map(Number)
        assert.equal(wire(water()).fruit_grow_water_num, amount)
        f.call('WaterFinish', { build_guid: 100 })
        f.wait(interval + 1)
        const reset = wire(f.tick())
        assert.equal(reset.state, 3)
        assert.equal(reset.fruit_grow_water_num, 0)
        assert.equal(reset.main_build_guid, 100)
        assert.equal(f.build(100).crop_info.main_build_guid, undefined)
        assert.equal(reset.state_finish_time, original.ready)
        assert.deepEqual(f.state().home.cropOutcomes[100], original)
    } finally {
        f.close()
    }
})

test('1049 rolls each source fruit product once and preserves the sealed award when technology changes', () => {
    const f = fixture({ fields: 0, builds: [orchardField(100)], technology: { 22050: 1, 20075: 1 } })
    try {
        f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 311914, itemnum: 1 }]))
        f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: 311914 }] })
        const draws = [999, 1000, 0]
        const rng = f.game.rng
        f.game.rng = (min, max) => (max === undefined && min === 10000 && draws.length ? draws.shift() : rng(min, max))
        f.call('FieldWater', { build_guid: 100 })
        f.game.rng = rng
        assert.equal(draws.length, 0)
        f.call('WaterFinish', { build_guid: 100 })
        const round = structuredClone(f.state().home.cropOutcomes[100])
        assert.deepEqual(round.modifiers, { extraChance: 1000, extraCount: 2 })
        assert.deepEqual(
            round.rewards.map((r) => r.itemnum),
            [8, 4, 3],
        )
        assert.deepEqual(round.drop_ids, [1310051, 1310052, 1310053])
        f.edit((s) => {
            s.home.technology.levels = {}
        })
        f.relogin()
        assert.deepEqual(f.state().home.cropOutcomes[100], round)
        f.wait(round.ready - f.now())
        const count = (id) => total(f.state().player.sbag_infos.items, id)
        const before = round.rewards.map((r) => count(r.itemid))
        f.call('FieldHarvest', { build_guid: 100 })
        assert.deepEqual(
            round.rewards.map((r, i) => count(r.itemid) - before[i]),
            [8, 4, 3],
        )
        assert.deepEqual(
            f.state().home.cropOutcomes[100].rewards.map((r) => r.itemnum),
            [6, 4, 1],
        )
    } finally {
        f.close()
    }
})

test('tree surprise progresses at harvest by seed, keeps the ordinary yield, and credits stored fruit only at claim', () => {
    const f = fixture({
        fields: 0,
        builds: [orchardField(100), orchardField(101, 1), orchardField(102, 2)],
        pets: { harvest: farmers.harvest },
    })
    const encode = protocol.encode
    const pity = () => f.state().home.treeSurprise?.chances
    const golden = () => farmHarvestProgressValue(tables, f.state(), [15090, 10])
    const item = (id) => total(f.state().player.sbag_infos.items, id)
    const harvest = (build_guid, is_pet = false) =>
        f
            .call('FieldHarvest', { build_guid, is_pet })
            .find((p) => p.id === protocol.byName.get('CSProtoFieldHarvest').id).data
    try {
        f.edit((s) =>
            grantRewards(tables, s, [
                { itemtype: 3, itemid: 311914, itemnum: 2 },
                { itemtype: 3, itemid: 310975, itemnum: 1 },
            ]),
        )
        f.call('FieldPlant', {
            plant_info: [100, 101, 102].map((build_guid) => ({
                build_guid,
                seed_id: build_guid === 102 ? 310975 : 311914,
            })),
        })
        for (const [build_guid, roll] of [
            [100, 9999],
            [101, 238],
            [102, 0],
        ]) {
            f.luck(roll)
            f.call('FieldWater', { build_guid })
            f.call('WaterFinish', { build_guid })
        }
        const before = structuredClone(f.state().home.cropOutcomes)
        assert.equal(pity(), undefined)
        f.luck(9999)
        f.relogin()
        assert.deepEqual(f.state().home.cropOutcomes, before)
        f.wait(before[100].ready - f.now())
        assert.deepEqual(harvest(100).drop_ids, before[100].drop_ids)
        assert.deepEqual(pity(), { 88: 523 })
        assert.equal(golden(), 0)
        const oldItem = item(1700006)
        protocol.encode = function (type, ...args) {
            if (type === protocol.byName.get('CSProtoFieldHarvest').rsp) throw Error('tree-award-encode')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => harvest(101), /tree-award-encode/)
        protocol.encode = encode
        assert.deepEqual(pity(), { 88: 523 })
        assert.equal(item(1700006), oldItem)
        const won = harvest(101)
        assert.deepEqual(won.drop_ids, [...before[101].drop_ids, 1310106])
        assert.deepEqual(
            won.reward.rewards.map((r) => r.itemnum),
            [6, 4, 1, 1],
        )
        assert.equal(item(1700006), oldItem + 1)
        assert.deepEqual(pity(), { 88: 238 })
        assert.equal(golden(), 1)
        assert.throws(() => harvest(101), /not ready/)
        f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1003, pet_guid: f.guids.harvest })
        const stored = harvest(102, true)
        assert.deepEqual(stored.drop_ids, [...before[102].drop_ids, 1310101])
        assert.deepEqual(pity(), { 58: 119, 88: 238 })
        assert.equal(total(f.build(20).auto_info.crops, 1700001), 1)
        assert.equal(golden(), 1)
        f.call('GetAutoWorkCropReward', { u32: 20 })
        assert.equal(golden(), 2)
        f.call('FieldUnplant', { u32: 102 })
        assert.deepEqual(pity(), { 58: 119, 88: 238 })
        // Historical cycles sealed before this feature have no private draw.
        f.edit((s) => {
            delete s.home.cropOutcomes[100].surprise
        })
        f.wait(f.state().home.cropOutcomes[100].ready - f.now())
        harvest(100)
        assert.deepEqual(pity(), { 58: 119, 88: 238 })
        // A high roll misses just below the maximum. It cannot miss when
        // the next harvest reaches the per-seed cap, even after login.
        f.edit((s) => {
            s.home.treeSurprise.chances[88] = 9999
        })
        const round = f.state().home.cropOutcomes[101]
        assert.equal(round.surprise.roll, 9999)
        harvest(101)
        assert.equal(pity()[88], 10000)
        f.relogin()
        f.wait(f.state().home.cropOutcomes[101].ready - f.now())
        assert.equal(harvest(101).drop_ids.at(-1), 1310106)
        assert.deepEqual(pity(), { 58: 119, 88: 238 })
    } finally {
        protocol.encode = encode
        f.close()
    }
})

function orchard(food, legacyPause = false) {
    const f = fixture({
        legacyPause,
        fields: 0,
        pets: { water: farmers.water, harvest: farmers.harvest },
        food,
        builds: [
            orchardField(100),
            orchardField(101, 1),
            orchardField(102, 0, 1),
            orchardField(103, 1, 1),
            orchardField(104, 3),
        ],
    })
    f.edit((s) =>
        grantRewards(
            tables,
            s,
            [310970, 311914].map((itemid) => ({ itemtype: 3, itemid, itemnum: 1 })),
        ),
    )
    f.call('FieldPlant', {
        plant_info: [
            { build_guid: 100, seed_id: 310970, follower_build_guids: [101, 102, 103] },
            { build_guid: 104, seed_id: 311914 },
        ],
    })
    for (const build_guid of [100, 104]) {
        f.call('FieldWater', { build_guid })
        f.call('WaterFinish', { build_guid })
    }
    for (const [name, work_type] of [
        ['water', 1002],
        ['harvest', 1003],
    ])
        f.call('ChoseAutoWorkPet', { build_guid: 20, work_type, pet_guid: f.guids[name] })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    return f
}
test('orchard workers water away from home and harvest two sealed rounds offline without duplicating storage', () => {
    const f = orchard(1000)
    try {
        const base = f.now(),
            ready = base + 48 * 3600
        const dna = () => f.state().home.dnaTrees.roots[100]
        const ordinary = () => f.state().home.cropOutcomes[104]
        const stored = () => f.build(20).auto_info.crops ?? []
        const dnaCount = () =>
            stored()
                .filter((r) => tables.find('pet_feed_item', r.itemid)?.type === 3)
                .reduce((sum, r) => sum + r.itemnum, 0)
        const sealed = structuredClone(ordinary())
        assert.equal(dna().ready, ready)
        assert.equal(sealed.ready, ready)
        f.wait(24 * 3600 + 21)
        f.tick()
        assert.equal(f.build(100).crop_info.fruit_grow_finish_water_time, base + 86400)
        assert.equal(f.build(104).crop_info.fruit_grow_finish_water_time, base + 86420)
        assert.equal(f.build(100).crop_info.water_pet, '0')
        assert.deepEqual(ordinary(), sealed)
        assert.equal(dna().generated, undefined)
        assert.equal(stored().length, 0)
        f.wait(ready + 86400 + 6 - f.now())
        f.relogin()
        assert.equal(dna().cycle, 3)
        assert.equal(ordinary().cycle, 3)
        assert.equal(dna().ready, ready + 2 * 86400)
        assert.equal(ordinary().ready, ready + 2 * 86400 + 5)
        assert.equal(dnaCount(), 2)
        assert.equal(f.state().home.dnaTrees.revision, 2)
        for (const item of sealed.rewards) assert(total(stored(), item.itemid) >= item.itemnum)
        for (const id of [100, 104]) assert.equal(f.state().home.fruitTreeStars.roots[id].last_cycle, 2)
        for (const id of [101, 102, 103]) assert.equal(f.build(id).crop_info.main_build_guid, 100)
        assert(f.build(30).pet_canteen.food_value < 1000)
        const saved = structuredClone(stored())
        f.relogin()
        assert.deepEqual(stored(), saved)
        f.call('GetAutoWorkCropReward', { u32: 20 })
        assert.equal(stored().length, 0)
    } finally {
        f.close()
    }
})
test('a timed farmer meal protects the active dish target through tick, rollback and relog', () => {
    const f = fixture({ pets: { plant: { ...farmers.plant, satiety_val: 11 } } })
    const request = { task_id: 106010, node_id: 195 }
    const graph = new TaskGraphs(tables).get(request.task_id)
    const encode = protocol.encode
    try {
        f.edit((s) => {
            s.tasks = [
                {
                    task_id: request.task_id,
                    nodes: [makeNode(graph, request.node_id, s)],
                    finish_nodes: [194],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: f.now(),
                },
            ]
            s.taskRecords = s.taskRecords.filter((r) => r.task_id !== request.task_id)
            s.taskEpochs[request.task_id] = 1
            grantRewards(tables, s, [{ itemtype: 3, itemid: 9002901, itemnum: 4 }])
        })
        f.call('TaskClientBefore', request)
        f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.plant, work_type: 1001 })
        f.call('AddPetFood', { build_guid: 30, operate_type: 1, items: [{ itemtype: 3, itemid: 9002901, itemnum: 4 }] })
        const before = f.state()
        assert.equal(before.taskWorkFoodWitnesses, undefined)
        f.wait(720)
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(9853).rsp) throw Error('meal-task-sync')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.tick(), /meal-task-sync/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        const started = f.tick()
        assert.equal(f.pet('plant').satiety_val, 10)
        assert.equal(f.pet('plant').canteen_id, 30)
        assert.equal(started.filter((p) => p.id === 6551).length, 0)
        f.wait(1)
        const meal = f.tick()
        assert.equal(meal.filter((p) => p.id === 6551).length, 1)
        assert.equal(f.build(30).pet_canteen.foods[0].itemnum, 3)
        assert.equal(f.pet('plant').satiety_val, 60)
        const saved = Object.values(f.state().taskWorkFoodWitnesses)[0]
        assert.equal(saved.source.kind, 'timed-labor-feeding')
        assert.equal(saved.value, 4)
        f.relogin()
        f.call('TaskClientCondAfter', { ...request, indexes: [0] })
        f.call('TaskClientAfter', request)
        assert(
            f
                .state()
                .tasks.find((t) => t.task_id === request.task_id)
                .finish_nodes.includes(request.node_id),
        )
        assert.equal(f.state().taskWorkFoodWitnesses, undefined)
    } finally {
        protocol.encode = encode
        f.close()
    }
})

function contestedMeal(delay = 0) {
    const f = fixture({
        pets: {
            plant: { ...farmers.plant, satiety_val: 11 },
            maker: { labor_infos: [{ labor_id: 2, labor_grade: 1 }], satiety_val: 1 },
        },
        food: 1,
        fields: 0,
        technology: { 11005: 1 },
    })
    f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 300000, itemnum: 20 }]))
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.plant, work_type: 1001 })
    f.call('PetStationed', { build_guid: 1, pet_guid: f.guids.maker, build_type: 1 })
    f.wait(delay)
    f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 2 })
    return f
}

test('the earlier crafting meal survives offline catch-up and a request at the farm boundary', (t) => {
    const f = contestedMeal()
    t.after(() => f.close())
    const start = f.now()
    assert.equal(f.state().home.productionJobs[1][0].seconds, 2)
    f.wait(720)
    const packets = f.relogin()
    const job = f.state().home.productionJobs[1][0]
    assert.equal(job.workCompleted, 2)
    assert.equal(job.workPaused, false)
    assert.equal(job.workProjection.total_finish_time, start + 4)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    assert.equal(f.pet('plant').satiety_val, 10)
    assert.equal(f.pet('maker').satiety_val, 0)
    assert(!packets.some((p) => p.id === 6551))
    const live = contestedMeal()
    t.after(() => live.close())
    live.wait(720)
    const reply = live.call('SetHomeName', { name: Buffer.from('now').toString('base64') })
    assert.deepEqual(live.state().home.productionJobs[1][0].workProjection, job.workProjection)
    assert.equal(live.pet('plant').satiety_val, 10)
    assert.deepEqual(
        reply.filter((p) => p.id === 6551).map((p) => p.data.pet_guid),
        [live.guids.maker],
    )
})

test('a delayed tick respects an earlier farmer meal and never completes a hungry craft retroactively', (t) => {
    const f = contestedMeal(719)
    t.after(() => f.close())
    const start = f.now()
    f.wait(5)
    const packets = f.tick()
    assert.deepEqual(
        packets.filter((p) => p.id === 6551).map((p) => p.data.pet_guid),
        [f.guids.plant],
    )
    const job = f.state().home.productionJobs[1][0]
    assert.equal(job.workCompleted, 1)
    assert.equal(job.workPaused, true)
    assert.equal(job.workProjection.start_time, start + 2)
    assert.equal(f.pet('plant').satiety_val, 10)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    f.relogin()
    assert.equal(f.state().home.productionJobs[1][0].workCompleted, 1)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
})
test('a single dish at a shared work deadline feeds only the first farmer and leaves both empty clocks intact', (t) => {
    const pets = Object.fromEntries(Object.entries(farmers).map(([name, data]) => [name, { ...data, satiety_val: 11 }]))
    const f = fixture({ pets })
    t.after(() => f.close())
    f.edit((s) => {
        const table = s.home.builds.find((b) => b.guid === 30).pet_canteen
        table.foods = [{ itemtype: 3, itemid: 9002901, itemnum: 1 }]
        table.food_value = 50
    })
    f.farmers()
    const start = f.now()
    f.wait(720)
    f.tick()
    assert.equal(f.pet('plant').canteen_id, 30)
    assert.equal(f.pet('water').satiety_val, 10)
    assert.equal(f.pet('harvest').satiety_val, 10)
    f.wait(1)
    const notices = f.tick().filter((p) => p.id === 6551)
    assert.deepEqual(
        notices.map((p) => p.data.pet_guid),
        [f.guids.plant],
    )
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    const balances = () => ['plant', 'water', 'harvest'].map((k) => f.pet(k).satiety_val)
    // The two workers without food kept working for one more second.
    assert.deepEqual(balances(), [60, 9, 9])
    f.wait(10 * 720)
    assert(!f.tick().some((p) => p.id === 6551))
    assert.deepEqual(balances(), [50, 0, 0])
    const { labor } = f.state().home.automation
    assert.equal(labor[f.guids.plant].emptySince, undefined)
    for (const id of [f.guids.water, f.guids.harvest]) assert.equal(labor[id].emptySince, start + 11 * 720)
})
test('three farmers eat at the exact fatigue threshold, update 6102 and 6517 once and retain their meal on login', () => {
    const pets = Object.fromEntries(Object.entries(farmers).map(([name, data]) => [name, { ...data, satiety_val: 11 }]))
    const f = fixture({ pets })
    try {
        f.edit((s) => {
            const canteen = s.home.builds.find((b) => b.guid === 30).pet_canteen
            canteen.foods = [{ itemtype: 3, itemid: 9002901, itemnum: 6 }]
            canteen.food_value = 300
        })
        f.farmers()
        f.wait(719)
        f.tick()
        assert.equal(f.build(30).pet_canteen.food_value, 300)
        assert.equal(f.pet('plant').satiety_val, 10, 'wire is floored before the exact threshold')
        f.wait(1)
        const start = f.tick()
        assert.equal(lastHome(start).home_builds.find((b) => b.guid === 30).pet_canteen.pets.length, 3)
        f.wait(1)
        const out = f.tick()
        const food = lastHome(out).home_builds.find((b) => b.guid === 30).pet_canteen
        assert.equal(food.food_value, 150)
        assert.equal(food.foods[0].itemnum, 3)
        const notices = out.filter((p) => p.id === 6551)
        assert.equal(notices.length, 3)
        assert.deepEqual(notices.map((p) => p.data.pet_guid).sort(), Object.values(f.guids).sort())
        assert(notices.every((p) => p.data.food_id === 9002901))
        for (const id of [6102, 6517]) assert(out.findIndex((p) => p.id === id) < out.indexOf(notices[0]))
        const wire = out.filter((p) => p.id === 6517).flatMap((p) => p.data.pet_infos.pets)
        for (const guid of Object.values(f.guids)) {
            const pet = wire.find((p) => p.guid === guid)
            assert.equal(pet.satiety_val, 60)
            assert(!pet.work_hungry && !pet.work_pause)
            assert(!f.state().home.automation.labor[guid].emptySince)
        }
        assert(!f.tick().some((p) => p.id === 6551))
        assert(!f.relogin().some((p) => p.id === 6551))
        assert.equal(f.build(30).pet_canteen.food_value, 150)
        f.wait(50 * 720)
        assert(
            !f.relogin().some((p) => p.id === 6551),
            'offline catch-up consumes meals without replaying notifications',
        )
        assert.equal(f.build(30).pet_canteen.food_value, 0)
        assert.equal(f.pet('water').satiety_val, 60)
    } finally {
        f.close()
    }
})
test('6106 keeps the last serving reserved until the worker finishes or leaves', (t) => {
    const f = fixture({ pets: { plant: { ...farmers.plant, satiety_val: 11 } }, food: 1 })
    t.after(() => f.close())
    const store = () => f.call('BuildUnlocate', { guid: 30 })
    const build_id = f.build(30).build_id
    f.edit((s) => {
        const row = s.home.inventory.find((x) => x.build_id === build_id)
        if (row) {
            row.used_num = 1
            row.total_num = Math.max(row.total_num, 1)
        } else s.home.inventory.push({ build_id, used_num: 1, total_num: 1, unlock: true })
    })
    assert.throws(store, { code: ErrorCode.HomeBuildCannotUnlocate })
    const slot = (pet_guid) => f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid })
    slot(f.guids.plant)
    f.wait(720)
    f.tick()
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    const before = structuredClone(f.state())
    assert.throws(store, { code: ErrorCode.CanteenIsRunning })
    assert.deepEqual(f.state(), before)
    slot('0')
    assert.equal(f.pet('plant').satiety_val, 11)
    assert(!f.pet('plant').canteen_id)
    store()
    assert(!f.build(30))
    f.wait(1)
    f.relogin()
    assert.equal(f.pet('plant').satiety_val, 11)
    assert.equal(f.state().home.storedBuilds.find((x) => x.guid === 30).pet_canteen.food_value, 0)
})
test('two workers reserve one serving each second and keep offline meals atomic after relogin', (t) => {
    const f = fixture({
        pets: { plant: { ...farmers.plant, satiety_val: 11 }, water: { ...farmers.water, satiety_val: 11 } },
        food: 200,
    })
    t.after(() => f.close())
    for (const [name, work_type] of [
        ['plant', 1001],
        ['water', 1002],
    ])
        f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids[name], work_type })
    f.wait(720)
    const check = (frames, amount, stock) => {
        const table = lastHome(frames).home_builds.find((x) => x.guid === 30).pet_canteen
        assert.equal(table.food_value, stock)
        assert.equal(table.pets.length, 2)
        const profiles = frames.filter((p) => p.id === 6517).flatMap((p) => p.data.pet_infos.pets)
        for (const { pet_guid, last_time, finish_time, food_id } of table.pets) {
            const pet = profiles.find((x) => x.guid === pet_guid)
            assert.equal(food_id, 306000)
            assert.equal(last_time, f.now())
            assert.equal(finish_time, f.now() + 1)
            assert.equal(pet.canteen_id, 30)
            assert.equal(pet.auto_state, 2)
            assert.equal(pet.satiety_val, amount)
        }
    }
    check(f.tick(), 10, 198)
    assert(!f.tick().some((p) => p.id === 6517))
    f.wait(1)
    check(f.tick(), 11, 196)
    f.wait(2)
    f.relogin()
    assert.equal(f.pet('plant').satiety_val, 99)
    assert.equal(f.pet('water').satiety_val, 99)
    assert(!f.pet('plant').canteen_id)
    assert.equal(f.build(30).pet_canteen.food_value, 20)
})
test('6517 marks hunger below ten without starting the empty-work clock', (t) => {
    const f = fixture({ pets: { plant: { ...farmers.plant, satiety_val: 11 } } })
    t.after(() => f.close())
    const guid = f.guids.plant
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: guid, work_type: 1001 })
    for (const value of [10, 9]) {
        f.wait(720)
        const row = f
            .tick()
            .filter((p) => p.id === 6517)
            .flatMap((p) => p.data.pet_infos.pets)
            .find((p) => p.guid === guid)
        assert.equal(row.satiety_val, value)
        assert.equal(row.work_hungry, value === 9)
        assert.equal(row.auto_state, 1)
        assert(!row.work_pause)
        assert.equal(f.state().home.automation.labor[guid].emptySince, undefined)
        assert.equal(f.state().homeEmptyWorkProgress?.active?.[guid], undefined)
    }
})
test('10785 publishes only due workers and never builds an unrelated battle snapshot during clock settlement', () => {
    const f = fixture({ pets: { plant: farmers.plant, idle: farmers.water } })
    const start = f.now(),
        guid = f.guids.plant,
        packet = f.game.packet
    try {
        f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: guid, work_type: 1001 })
        const before = structuredClone(f.pet('idle'))
        f.wait(720)
        const encoded = [],
            checkpoint = structuredClone(f.state())
        let fail = true
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoPetInfoSync' && fail) throw Error('worker clock packet failed')
            encoded.push(name)
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.call('WorldTimeSync', { world_time: 2001 }), /worker clock packet failed/)
        assert.deepEqual(f.state(), checkpoint)
        fail = false
        const frames = f.call('WorldTimeSync', { world_time: 2001 })
        const pets = frames.filter((p) => p.id === 6517).flatMap((p) => p.data.pet_infos.pets)
        assert.deepEqual(
            pets.map((p) => p.guid),
            [guid],
        )
        assert.equal(pets[0].work_start_time, start + 720)
        assert.equal(pets[0].satiety_val, 99)
        assert.equal(f.state().player.basic_info.world_time, 2001)
        assert.deepEqual(f.pet('idle'), before)
        assert(!encoded.includes('CSProtoHeroAttrInfoSync'))
        assert(!encoded.includes('CSProtoPetBoxInfoSync'))
        assert(!frames.some((p) => [10006, 10009, 6547].includes(p.id)))
        assert(!f.call('WorldTimeSync', { world_time: 2002 }).some((p) => p.id === 6517))
    } finally {
        f.game.packet = packet
        f.close()
    }
})
test('6517 farm clock follows whole periods with savings and leaves fractional billing alone', () => {
    const f = fixture({ pets: { plant: farmers.plant }, technology: { 20071: 1 } })
    const start = f.now(),
        guid = f.guids.plant
    const profile = (out) =>
        out
            .filter((p) => p.id === 6517)
            .flatMap((p) => p.data.pet_infos?.pets ?? [])
            .find((p) => p.guid === guid)
    try {
        const assigned = f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: guid, work_type: 1001 })
        assert.equal(profile(assigned).work_start_time, start)
        f.wait(719)
        f.tick()
        assert.equal(f.pet('plant').work_start_time, start)
        assert.equal(f.pet('plant').satiety_val, 99)
        f.wait(1)
        const boundary = f.tick()
        assert.equal(profile(boundary).work_start_time, start + 720)
        assert(!boundary.some((p) => p.id === 6102))
        assert(!profile(f.tick()))
        f.wait(9 * 720 + 17)
        const login = profile(f.relogin())
        assert.equal(login.work_start_time, start + 10 * 720)
        assert.equal(login.satiety_val, 90)
        f.wait(720 - 17)
        const response = f.call('SetHomeName', { name: Buffer.from('clock').toString('base64') })
        assert.equal(profile(response).work_start_time, start + 11 * 720)
        const removed = f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: '0', work_type: 1001 })
        assert.equal(profile(removed).work_start_time, 0)
    } finally {
        f.close()
    }
})

test('empty timed farm work keeps the true depletion time across login, threshold and automatic harvest', () => {
    const f = orchard(0)
    const base = f.now(),
        start = base + 720 * 100
    const check = (out) => {
        const hub = out.find((p) => p.id === 6102 && p.data.home_hub)?.data.home_hub
        const wire = out.find((p) => p.id === 6517 && p.data.pet_infos?.pets?.length)?.data.pet_infos.pets
        for (const name of ['water', 'harvest']) {
            const pet = wire.find((p) => p.guid === f.guids[name])
            assert.equal(pet.work_hungry, true)
            assert.equal(pet.auto_state, 1)
            assert.equal(!!pet.work_pause, false)
            assert.equal(pet.work_start_time, base + Math.floor((f.now() - base) / 720) * 720)
            assert.equal(hub.satiety_zero_work_pets.find((r) => r.pet_guid === pet.guid).start_time, start)
        }
    }
    try {
        f.wait(25 * 3600)
        check(f.relogin())
        assert.equal(f.state().homeEmptyWorkProgress.nextAt, start + 86400)
        assert(!f.state().achievements.entries[2060021]?.finishTime)
        f.wait(start + 86400 - f.now())
        f.tick()
        assert(f.state().achievements.entries[2060021].finishTime)
        assert.equal(f.state().homeEmptyWorkProgress.nextAt, null)
        f.wait(base + 49 * 3600 - f.now())
        check(f.relogin())
        assert.equal(f.state().home.dnaTrees.roots[100].cycle, 2)
        assert.equal(f.state().home.cropOutcomes[104].cycle, 2)
        assert(f.build(20).auto_info.crops.length > 0)
    } finally {
        f.close()
    }
})

test('invalid lumber duty stops before catch-up without changing prior stock or billing its replacement', (t) => {
    const ability = { labor_infos: [{ labor_id: 3, labor_grade: 1 }] }
    const f = fixture({ pets: { cutter: { ...ability, satiety_val: 11 }, replacement: ability }, food: 100 })
    t.after(() => f.close())
    const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
    const assign = (pet_guid) => f.call('PetStationed', { build_guid: wood, build_type: 1, pet_guid })
    const stock = () => f.build(wood).collect_build_data.items
    const job = () => f.state().home.collectionProduction[wood]
    const invalidate = (name) =>
        f.edit((s) => {
            const pet = s.pets.find((p) => p.guid === f.guids[name])
            pet.labor_infos = [{ labor_id: 6, labor_grade: 1 }]
        })
    assign(f.guids.cutter)
    const period = job().clocks[0].seconds
    f.wait(period)
    f.tick()
    const prior = structuredClone(stock())
    assert(prior.length > 0)
    const before = f.pet('cutter').satiety_val
    const remaining = job().clocks[0].next - f.state().home.automation.labor[f.guids.cutter].from
    invalidate('cutter')
    f.wait(720)
    f.relogin()
    assert.deepEqual(stock(), prior)
    assert.equal(job().pet, '0')
    assert.equal(f.pet('cutter').satiety_val, before)
    assert.equal(f.build(30).pet_canteen.food_value, 100)
    assert.equal(f.state().home.automation.labor[f.guids.cutter], undefined)
    assert.equal(f.build(wood).station_pet_guid, f.guids.cutter)
    assign(f.guids.replacement)
    assert.equal(job().pet, f.guids.replacement)
    assert.equal(job().clocks[0].next, f.now() + remaining)
    assert.deepEqual(stock(), prior)
    f.wait(remaining)
    f.tick()
    assert.notDeepEqual(stock(), prior)
})
test('free lumber vacancy releases an ineligible worker without letting it pin or collect on login', (t) => {
    const f = fixture({
        pets: { cutter: { labor_infos: [{ labor_id: 3, labor_grade: 1 }], satiety_val: 11 } },
        food: 100,
    })
    t.after(() => f.close())
    const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
    f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
    assert.equal(f.state().home.automation.free[wood], f.guids.cutter)
    f.edit((s) => {
        s.pets.find((p) => p.guid === f.guids.cutter).labor_infos = []
    })
    assert.throws(() => f.call('PetStationed', { build_type: 1, build_guid: wood, pet_guid: f.guids.cutter }), {
        code: ErrorCode.PetLaborNotMatch,
    })
    f.wait(720)
    f.relogin()
    assert.equal(f.build(wood).station_pet_guid, '0')
    assert.equal(f.build(wood).collect_build_data.items.length, 0)
    assert.equal(f.pet('cutter').satiety_val, 11)
    assert.equal(f.build(30).pet_canteen.food_value, 100)
    assert.equal(f.pet('cutter').work_status, 7)
})
test('official lumber cadence preserves separate XP, stock counts and the fraction of an old running clock', () => {
    const f = fixture({
        pets: { cutter: { satiety_val: 0, talent_id: [20010120], labor_infos: [{ labor_id: 3, labor_grade: 20 }] } },
    })
    try {
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        const job = () => f.state().home.collectionProduction[wood]
        const clocks = () => Object.fromEntries(job().clocks.map((c) => [c.product, c.seconds]))
        // Official 20261208022645 lines 1,555,650,728,3680.
        assert.deepEqual(clocks(), {
            131000101: 99,
            131000201: 166,
            136000101: 531,
            136000201: 531,
            136000301: 531,
            1300511450: 360,
        })
        const wire = (packets) =>
            packets
                .filter((p) => p.id === 6102)
                .flatMap((p) => p.data.home_builds ?? [])
                .find((b) => b.guid === wood).collect_build_data
        const count = (data, id) => data.product_infos.find((c) => c.product_id === id).collect_num
        f.wait(531)
        const stock = wire(f.tick())
        assert(stock.product_infos.every((c) => c.last_collect_time === 0))
        assert.equal(count(stock, 131000101), 35)
        assert.equal(count(stock, 131000201), 12)
        assert.equal(count(stock, 136000101), 1)
        assert.equal(count(stock, 1300511450), 6)
        const claimed = wire(f.call('CollectGetReward', { guid: [wood] }))
        assert(claimed.product_infos.every((c) => c.collect_num === 0))
        f.edit((s) => {
            const old = s.home.collectionProduction[wood].clocks.find((c) => c.product === 131000101)
            old.seconds = 1000
            old.next = f.now() + 500
        })
        const restored = wire(f.relogin())
        assert.equal(restored.product_infos.find((c) => c.product_id === 131000101).next_collect_time, f.now() + 50)
        assert.equal(count(restored, 131000101), 0)
        f.wait(50)
        assert.equal(count(wire(f.tick()), 131000101), 7)
    } finally {
        f.close()
    }
})

test('6102 full wood and fiber stacks keep their cadence while fruit and XP continue', () => {
    const f = fixture({
        pets: { cutter: { satiety_val: 0, talent_id: [20010120], labor_infos: [{ labor_id: 3, labor_grade: 20 }] } },
    })
    try {
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        const state = f.state()
        const build = state.home.builds.find((row) => row.build_id === LUMBER.id)
        const job = state.home.collectionProduction[build.guid]
        // Same station in 20261210234144:526 and 20261211000513:95.
        const offset = f.now() - 1796917300
        const rows = [
            [131000101, 300000, 24000, 1796917372, 24000, 1796918758],
            [131000201, 317001, 10000, 1796917494, 10000, 1796918822],
            [136000101, 306006, 791, 1796917576, 794, 1796919169],
            [136000201, 306000, 791, 1796917576, 794, 1796919169],
            [136000301, 306004, 791, 1796917576, 794, 1796919169],
            [1300511450, 1003, 7001, 1796917701, 7019, 1796918781],
        ]
        build.collect_build_data.items = rows.map(([source_product_id, item_id, item_num, due]) => {
            job.clocks.find((c) => c.product === source_product_id).next = due + offset
            return { source_product_id, item_type: item_id === 1003 ? 10 : 3, item_id, item_num }
        })
        const fixed = () => assert.fail('sealed or fixed output must not reroll')
        settleCollections(tables, state, 1796918700 + offset, fixed)
        assert.equal(job.blocked, false)
        for (const [id, , , , count, due] of rows) {
            const info = build.collect_build_data.product_infos.find((row) => row.product_id === id)
            assert.equal(info.collect_num, count)
            assert.equal(info.next_collect_time, due + offset)
        }
        assert.deepEqual(
            job.clocks.filter((c) => c.pending).map((c) => c.pending),
            [7, 4],
        )
        // Resume old partial-storage pauses without backpay or rerolling.
        job.blocked = true
        for (const c of job.clocks) c.remaining = (c.next - offset - 1796918700) / c.seconds
        const resume = offset + 1796918700 + 86400
        retimeCollections(tables, state, resume)
        assert.equal(job.blocked, false)
        assert.equal(job.clocks.find((c) => c.product === 136000101).next, resume + 469)
        assert.equal(settleCollections(tables, state, resume, fixed), false)
    } finally {
        f.close()
    }
})

test('offline fixed collection matches ordered rolls through the first full second and sealed remainder', () => {
    const f = fixture({
        pets: { cutter: { satiety_val: 0, talent_id: [20010120], labor_infos: [{ labor_id: 3, labor_grade: 20 }] } },
    })
    try {
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        const bulk = structuredClone(f.state()),
            ordered = structuredClone(bulk)
        const job = (s) => s.home.collectionProduction[wood]
        const storage = (s) => s.home.builds.find((b) => b.guid === wood).collect_build_data
        const rng = () => assert.fail('fixed drops must not consume random rolls')
        let now = f.now()
        const advance = (elapsed, blocked) => {
            const to = f.now() + elapsed
            // Never reach the batch threshold on the reference path.
            while (now < to && !job(ordered).blocked) {
                now = Math.min(to, now + 500)
                settleCollections(tables, ordered, now, rng)
            }
            settleCollections(tables, bulk, to, rng)
            assert.equal(job(bulk).blocked, blocked)
            assert.deepEqual(job(bulk), job(ordered))
            assert.deepEqual(storage(bulk), storage(ordered))
        }
        advance(3 * 86400, false)
        // Keep the six-day full-storage case by seeding the last three
        // stacks. Their last free unit now determines the actual stop time.
        for (const s of [bulk, ordered])
            for (const item of storage(s).items)
                if ([306000, 306004, 306006].includes(item.item_id)) item.item_num += 1100
        advance(900 * 531 - 1, false)
        assert(job(bulk).clocks.some((c) => c.pending > 0))
        advance(900 * 531, true)
        advance(6 * 86400, true)
        assert(job(bulk).clocks.some((c) => c.pending > 0))
        assert(job(bulk).clocks.every((c) => c.remaining >= 0 && c.remaining <= 1))
    } finally {
        f.close()
    }
})

test('6156 moves an elemental collector directly to watering and preserves collection progress', (t) => {
    const f = fixture({
        builds: [
            {
                guid: 205,
                build_id: 130041,
                build_type: 24,
                status: 1,
                locate: { block_id: 101, anchor: gridAnchor(-32, -9), direction: 0 },
            },
        ],
    })
    t.after(() => f.close())
    const guid = f.edit((s) => {
        grantRewards(tables, s, [{ itemtype: 5, itemid: 500002, itemnum: 1 }])
        const pet = s.pets.find((row) => row.config_id === 500002)
        assert.deepEqual(
            pet.labor_infos.map((l) => l.labor_id),
            [4, 6],
        )
        return pet.guid
    })
    f.call('PetStationed', { build_guid: 205, build_type: 1, pet_guid: guid })
    const job = () => f.state().home.collectionProduction[205]
    const worker = () => f.state().pets.find((p) => p.guid === guid)
    assert.equal(job().pet, guid)
    const old = structuredClone(job().clocks)
    f.wait(5)
    const req = { build_guid: 20, work_type: 1002, pet_guid: guid, out_hub: false }
    const packets = f.call('ChoseAutoWorkPet', req)
    assert.equal(f.build(205).station_pet_guid, '0')
    assert.equal(job().pet, '0')
    assert.equal(f.build(20).auto_info.water_pet, guid)
    assert.equal(worker().work_build, 20)
    assert.equal(worker().work_status, 5)
    assert.equal(worker().capacity_id, 1002)
    assert.equal(f.state().home.stationPets.filter((id) => id === guid).length, 1)
    assert.equal(job().clocks.length, old.length)
    for (const [i, clock] of job().clocks.entries())
        assert.equal(clock.remaining, (old[i].next - f.now()) / old[i].seconds)
    assert(packets.some((p) => p.id === 6156))
})

test('6517 precise gathering starts at dispatch and clears when the worker leaves the hub', () => {
    const f = fixture({ pets: { cutter: { labor_infos: [{ labor_id: 3, labor_grade: 1 }] } } })
    try {
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        const guid = f.guids.cutter
        const assigned = f.call('PetStationed', { build_guid: wood, build_type: 1, pet_guid: guid })
        const worker = assigned.find((p) => p.id === 6517).data.pet_infos.pets.find((p) => p.guid === guid)
        assert.equal(worker.work_start_time, f.now())
        f.wait(580)
        f.tick()
        assert.equal(f.pet('cutter').work_start_time, f.now() - 4)
        f.call('PetStationInHomeHub', { type: 1, pet_guid: guid })
        assert.equal(f.pet('cutter').work_start_time, 0)
        assert.equal(f.state().home.automation.labor[guid], undefined)
    } finally {
        f.close()
    }
})

test('full gathering storage does not charge idle hours on individual and aggregate collection', () => {
    const f = fixture({ pets: { cutter: { labor_infos: [{ labor_id: 3, labor_grade: 1 }] } } })
    try {
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        const job = () => f.state().home.collectionProduction[wood]
        const labor = () => f.state().home.automation.labor[f.guids.cutter]
        const stream = () => job().clocks.find((c) => c.product === 131000101)
        const full = LUMBER.collectionlimit * LUMBER.collectionlatticelimit
        const partial = structuredClone(f.state())
        const worker = partial.pets.find((p) => p.guid === f.guids.cutter)
        const initial = worker.satiety_val
        partial.home.builds.find((b) => b.guid === wood).collect_build_data.items = [
            {
                item_id: 300000,
                item_type: 3,
                item_num: full - LUMBER.collectionlatticelimit,
                source_product_id: 131000101,
            },
            { item_id: 317001, item_type: 3, item_num: 1, source_product_id: 131000201 },
        ]
        settleHomeAutomation(tables, partial, f.now() + 576, f.game.rng, config.homeAutomationPolicy)
        assert.equal(partial.home.collectionProduction[wood].blocked, false)
        assert.equal(partial.pets.find((p) => p.guid === worker.guid).satiety_val, initial - 1)
        const fill = () => {
            // Set up the last free unit immediately before the next wood roll,
            // after any faster intervening non-wood clocks have been settled.
            f.wait(Math.max(0, Math.ceil(stream().next - f.now()) - 1))
            f.tick()
            f.edit((s) => {
                const build = s.home.builds.find((r) => r.guid === wood)
                build.collect_build_data.items = [
                    { item_id: 300000, item_type: 3, item_num: full - 1, source_product_id: 131000101 },
                ]
            })
            f.wait(Math.ceil(stream().next - f.now()))
            f.tick()
            assert.equal(job().blocked, true)
            assert.equal(stream().pending, 6)
            assert.equal(f.pet('cutter').auto_state, 3)
        }
        const stock = () => f.build(wood).collect_build_data.items.find((i) => i.item_id === 300000)?.item_num ?? 0
        const resume = (claim) => {
            const balance = f.pet('cutter').satiety_val
            const frozen = f.pet('cutter').work_start_time
            assert(frozen > 0)
            assert.equal(stock(), full)
            f.wait(8 * 3600)
            // Probe an offline settlement on a copy. The live claim must still
            // resume directly, with no intervening tick or login.
            const copy = structuredClone(f.state())
            settleHomeAutomation(tables, copy, f.now(), f.game.rng, config.homeAutomationPolicy)
            assert.equal(copy.home.automation.labor[f.guids.cutter].displayAt, frozen)
            claim()
            assert.equal(job().blocked, false)
            assert.equal(f.pet('cutter').auto_state, 1)
            assert.equal(labor().from, f.now())
            assert.equal(f.pet('cutter').work_start_time, f.now())
            assert.equal(stock(), 0)
            f.wait(1)
            f.tick()
            assert.equal(f.pet('cutter').satiety_val, balance)
            assert.equal(stock(), 6)
            f.tick()
            assert.equal(stock(), 6)
            f.wait(576)
            f.tick()
            assert.equal(f.pet('cutter').satiety_val, balance - 1)
            assert.equal(f.pet('cutter').work_start_time, f.now() - 1)
        }
        fill()
        resume(() => f.call('CollectGetReward', { guid: [wood] }))
        fill()
        resume(() => f.call('GetAllBuildReward', { build_guid: [wood] }))
    } finally {
        f.close()
    }
})

test('empty timed gathering resumes a legacy pause only from now and removes its hub timer on refill', () => {
    const f = fixture({
        legacyPause: true,
        pets: { cutter: { satiety_val: 0, labor_infos: [{ labor_id: 3, labor_grade: 1 }] } },
    })
    try {
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        assert.equal(f.pet('cutter').work_pause, true)
        f.wait(90000)
        f.game.homeAutomationPolicy = config.homeAutomationPolicy
        const first = f.relogin(),
            guid = f.guids.cutter,
            start = f.now()
        const hub = (out) => out.find((p) => p.id === 6102 && p.data.home_hub)?.data.home_hub
        assert.equal(f.pet('cutter').work_pause, false)
        assert.equal(f.pet('cutter').work_start_time, start)
        assert.deepEqual(hub(first).satiety_zero_work_pets, [{ pet_guid: guid, start_time: start }])
        assert.equal(f.state().homeEmptyWorkProgress.active[guid].start, start)
        assert.equal(f.build(wood).collect_build_data.items.length, 0)
        const clock = f.state().home.collectionProduction[wood].clocks[0]
        f.wait(Math.ceil(clock.next - start) + 1)
        f.relogin()
        assert(f.build(wood).collect_build_data.items.length > 0)
        assert.equal(f.state().homeEmptyWorkProgress.active[guid].start, start)
        f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 306000, itemnum: 40 }]))
        const after = f.call('AddPetFood', {
            build_guid: 30,
            operate_type: 1,
            items: [{ itemid: 306000, itemnum: 40 }],
        })
        assert.equal(f.pet('cutter').canteen_id, 30)
        assert.equal(f.pet('cutter').satiety_val, 0)
        assert.equal(f.build(30).pet_canteen.food_value, 39)
        f.wait(40)
        const finish = f.tick()
        assert.equal(f.pet('cutter').satiety_val, 40)
        assert.equal(
            finish.find((p) => p.id === 6517).data.pet_infos.pets.find((p) => p.guid === guid).work_hungry,
            false,
        )
        assert.deepEqual(hub(after).satiety_zero_work_pets, [])
        assert.equal(f.state().homeEmptyWorkProgress.active[guid], undefined)
        assert(!f.state().achievements.entries[2060021]?.finishTime)
    } finally {
        f.close()
    }
})
test('legacy pause policy does not employ hungry orchard workers or backfill a legacy cursor', () => {
    const f = orchard(0, true)
    try {
        f.wait(72 * 3600)
        f.relogin()
        assert(f.pet('water').work_pause && f.pet('harvest').work_pause)
        const root = f.state().home.dnaTrees.roots[100]
        assert(root.generated)
        assert.equal(root.cycle, 1)
        assert.equal(f.state().home.cropOutcomes[104].cycle, 1)
        assert.equal(f.build(20).auto_info.crops?.length ?? 0, 0)
        f.edit((s) => {
            delete s.home.automation.treeFrom
            grantRewards(tables, s, [{ itemtype: 3, itemid: 306000, itemnum: 200 }])
        })
        f.call('AddPetFood', { build_guid: 30, operate_type: 1, items: [{ itemid: 306000, itemnum: 200 }] })
        f.edit((s) => {
            delete s.home.automation.treeFrom
        })
        f.wait(3600)
        f.relogin()
        assert.equal(f.state().home.automation.treeFrom, f.now())
        assert.equal(f.state().home.dnaTrees.roots[100].cycle, 2)
        assert.equal(
            f.state().home.dnaTrees.roots[100].ready,
            f.now() + 86400,
            'a pre-update fruit is picked now, not at its old maturity',
        )
        assert.equal(
            f.state().home.cropOutcomes[104].cycle,
            1,
            'second root still waits for the shared harvest cooldown',
        )
        assert.equal(f.state().home.dnaTrees.revision, 1)
    } finally {
        f.close()
    }
})

function scheduledMeals(cap, start = true) {
    const f = fixture({
        pets: {
            plant: { ...farmers.plant, satiety_val: 11 },
            maker: { labor_infos: [{ labor_id: 2, labor_grade: 1 }], satiety_val: 10 },
        },
        food: 1,
        fields: 2,
        seeds: 2,
        technology: { 11005: 1 },
    })
    f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 300000, itemnum: 60 }]))
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.plant, work_type: 1001 })
    f.call('PetStationed', { build_guid: 1, pet_guid: f.guids.maker, build_type: 1 })
    f.stock()
    f.wait(705)
    if (start) f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 11 })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    const policy = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: cap } }
    f.wait(25)
    return f
}

test('a capped farm pass cannot feed a later queue before the earlier farmer on login or a same-second request', (t) => {
    const f = scheduledMeals(1)
    t.after(() => f.close())
    const state = () => f.state().home
    const job = () => state().productionJobs[1][0]
    const end = f.now()
    f.relogin()
    assert(state().automation.farm.behind)
    assert.equal(state().automation.farm.from, end - 25)
    assert.equal(job().workCompleted, 0)
    assert.equal(f.build(30).pet_canteen.food_value, 1)
    f.call('SetHomeName', { name: Buffer.from('same').toString('base64') })
    assert.equal(job().workCompleted, 0)
    assert.equal(f.build(30).pet_canteen.food_value, 1)
    f.wait(1)
    f.tick()
    assert(!state().automation.farm.behind)
    assert.equal(job().workCompleted, 10)
    assert.equal(job().workPaused, true)
    assert.equal(job().workProjection.start_time, end - 5)
    assert.equal(f.pet('plant').satiety_val, 10)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    f.relogin()
    assert.equal(job().workCompleted, 10)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
})

test('production requested between capped farm passes starts at the request and cannot complete during the offline gap', (t) => {
    const f = scheduledMeals(1, false)
    t.after(() => f.close())
    f.relogin()
    assert(f.state().home.automation.farm.behind)
    const at = f.now()
    f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 2 })
    const job = () => f.state().home.productionJobs[1][0]
    assert.equal(job().workProjection.start_time, at)
    assert.equal(job().workCompleted, 0)
    assert.equal(f.pet('maker').satiety_val, 10)
    f.wait(1)
    f.tick()
    assert.equal(job().workCompleted, 0)
    assert.equal(job().workProjection.start_time, at)
    assert.equal(job().workProjection.total_finish_time, at + 4)
    assert.equal(f.pet('plant').satiety_val, 10)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    f.wait(3)
    f.tick()
    assert.equal(job().workCompleted, 2)
    assert.equal(f.pet('maker').satiety_val, 8)
})

function boundedHome(cap) {
    const f = fixture({
        pets: {
            animal: {},
            gather: { labor_infos: [{ labor_id: 9, labor_grade: 1 }] },
            plant: { ...farmers.plant, satiety_val: 11 },
        },
        food: 1,
        fields: 4,
        seeds: 4,
    })
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.plant, work_type: 1001 })
    f.call('RanchSetPetOption', { block_id: 201, slot: 1, pet_guid: f.guids.animal, work_type: 1 })
    f.call('RanchSetPetOption', { block_id: 201, slot: 0, pet_guid: f.guids.gather, work_type: 2 })
    f.stock()
    f.wait(705)
    f.disconnect()
    const policy = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: cap } }
    f.wait(25)
    f.relogin()
    return f
}

function lateCanteen() {
    const f = fixture({
        pets: {
            plant: { ...farmers.plant, satiety_val: 100 },
            maker: { labor_infos: [{ labor_id: 2, labor_grade: 1 }], satiety_val: 10 },
        },
        food: 0,
        fields: 4,
        seeds: 4,
        technology: { 11005: 1 },
    })
    f.edit((s) =>
        grantRewards(tables, s, [
            { itemtype: 3, itemid: 300000, itemnum: 60 },
            { itemtype: 3, itemid: 306000, itemnum: 3 },
        ]),
    )
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.plant, work_type: 1001 })
    f.call('PetStationed', { build_guid: 1, pet_guid: f.guids.maker, build_type: 1 })
    f.stock()
    f.wait(680)
    f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 11 })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    const policy = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: 1 } }
    f.wait(50)
    return f
}

test('farm catch-up protects active sowing on reserve activation, direct wear and quick edit until the last slice', (t) => {
    const f = fixture({ pets: { plant: farmers.plant }, fields: 5, seeds: 4 })
    t.after(() => f.close())
    const pet_guid = f.guids.plant,
        hero_guid = f.state().player.heros_info.heros[0].guid
    const infos = [{ pet_guid, hero_guid }]
    const activate = () => f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
    const edit = (id) => f.call('QuickChangeGroupInfo', { type: 1, id, infos })
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid })
    f.stock()
    const p = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...p, farm: { ...p.farm, maxActionsPerPass: 1 } }
    f.disconnect()
    f.wait(60)
    f.relogin()
    const left = () => total(f.build(20).auto_info.seeds, WHEAT)
    assert.equal(left(), 3)
    edit(2)
    assert.equal(left(), 2)
    assert(f.state().home.automation.farm.behind)
    const before = structuredClone(f.state())
    const busy = { code: ErrorCode.SysBusy }
    assert.throws(activate, busy)
    assert.throws(() => f.call('WearPet', infos[0]), busy)
    assert.throws(() => edit(1), busy)
    assert.deepEqual(f.state(), before)
    f.wait(1)
    f.tick()
    assert.equal(left(), 1)
    assert(f.state().home.automation.farm.behind)
    activate()
    assert.equal(left(), 0)
    assert(!f.state().home.automation.farm.behind)
    assert.equal(f.pet('plant').work_status, 0)
    assert.equal(f.pet('plant').hero_id, hero_guid)
    assert.equal(f.state().player.group_mgrs.find((m) => m.type === 1).cur_group, 2)
    for (const guid of [100, 101, 102, 103]) assert.equal(f.build(guid).crop_info.state, 1)
})

test('pending farm slices reject conflicting seed and worker edits until the timer catches up', (t) => {
    const f = fixture({ pets: { plant: farmers.plant, water: farmers.water }, fields: 5, seeds: 6 })
    t.after(() => f.close())
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
    const put = (count) => f.call('QuickOperateSeedStore', { build_guid: 20, items: [seed(count)] })
    put(4)
    const policy = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: 1 } }
    f.disconnect()
    f.wait(60)
    f.relogin()
    assert(f.state().home.automation.farm.behind)
    const before = structuredClone(f.state().home)
    const assign = () => f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1002, pet_guid: f.guids.water })
    const busy = { code: ErrorCode.SysBusy }
    assert.throws(() => put(2), busy)
    assert.throws(() => f.call('OperateSeedStorehouse', { build_guid: 20, operate_type: 2, seed: seed(1) }), busy)
    assert.throws(assign, busy)
    assert.throws(() => f.call('PetStationInHomeHub', { pet_guid: f.guids.plant, type: 1 }), busy)
    assert.throws(() => f.call('FieldPlant', { plant_info: [{ build_guid: 104, seed_id: WHEAT }] }), busy)
    assert.deepEqual(f.state().home, before)
    for (let i = 0; i < 3; i++) {
        f.wait(1)
        f.tick()
    }
    assert(!f.state().home.automation.farm.behind)
    put(2)
    assign()
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 2)
    for (const guid of [100, 101, 102, 103]) assert.equal(f.build(guid).crop_info.state, 1)
    assert(!f.build(104).crop_info.seed_id)
})

test('seed transfers on the login second first settle the last outstanding sowing action', (t) => {
    const f = fixture({ pets: { plant: farmers.plant }, fields: 3, seeds: 3 })
    t.after(() => f.close())
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
    const stock = (n) => f.call('QuickOperateSeedStore', { build_guid: 20, items: [seed(n)] })
    stock(2)
    const policy = f.game.homeAutomationPolicy
    f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: 1 } }
    const start = f.now()
    f.disconnect()
    f.wait(60)
    f.relogin()
    assert(f.state().home.automation.farm.behind)
    const left = () => total(f.build(20).auto_info.seeds, WHEAT)
    assert.equal(left(), 1)
    assert.throws(() => f.call('OperateSeedStorehouse', { build_guid: 20, operate_type: 2, seed: seed(1) }), {
        code: ErrorCode.SeedNumNotEnough,
    })
    assert.equal(left(), 1, 'failed withdrawal rolls back its pre-settlement')
    stock(1)
    assert(!f.state().home.automation.farm.behind)
    assert.equal(f.build(101).crop_info.state_start_time, start + 10)
    f.wait(1)
    f.tick()
    assert.equal(left(), 1)
    assert(!f.build(102).crop_info.seed_id)
})

test('6540 between catch-up passes cannot complete a paused unit before the deposit and withdrawal cancels pending food', (t) => {
    const f = lateCanteen()
    t.after(() => f.close())
    const q = () => f.state().home.productionJobs[1][0]
    const meal = (operate_type, itemnum) =>
        f.call('AddPetFood', { build_guid: 30, operate_type, items: [{ itemid: 306000, itemnum }] })
    f.relogin()
    assert(f.state().home.automation.farm.behind)
    const at = f.now()
    meal(1, 2)
    meal(0, 1)
    f.store.flushPending()
    const saved = () => committedPlayer(f.store, f.state().player.basic_info.id).persisted.home
    assert.deepEqual(saved().automation.foodArrivals, [{ at, build: 30, id: 306000, count: 1 }])
    assert.equal(f.build(30).pet_canteen.food_value, 1)
    assert.equal(q().workCompleted, 10)
    assert(q().workPaused)
    const checkpoint = structuredClone(f.state().home)
    const encode = protocol.encode
    try {
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(6102).rsp) throw Error('rollback-restock')
            return encode.call(this, type, ...args)
        }
        f.wait(1)
        assert.throws(() => f.tick(), /rollback-restock/)
    } finally {
        protocol.encode = encode
    }
    assert.deepEqual(f.state().home, checkpoint)
    const frames = f.tick()
    assert.equal(frames.filter((p) => p.id === 6551).length, 1)
    assert.equal(f.state().home.automation.foodArrivals, undefined)
    f.store.flushPending()
    assert.equal(saved().automation.foodArrivals, undefined)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    assert.equal(q().workCompleted, 10)
    assert.equal(q().workProjection.total_finish_time, at + 2)
    f.wait(1)
    f.tick()
    assert.equal(q().workCompleted, 11)
    assert.equal(q().workProjection.total_finish_time, at + 2)
    f.relogin()
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    assert.equal(q().workCompleted, 11)
})

test('capped home login keeps pre-login sowing and ranch pickup through a meal, then returns control to the client', (t) => {
    const f = boundedHome(1)
    t.after(() => f.close())
    const login = f.now(),
        farm = () => f.state().home.automation.farm,
        ranch = () => f.state().home.ranches[201]
    assert.equal(farm().backgroundUntil, login)
    assert.equal(farm().from, login - 25)
    f.call('SetHomeName', { name: Buffer.from('same').toString('base64') })
    assert.equal(ranch().drops.length, 0)
    assert.equal(ranch().stores.length, 0)
    f.wait(20)
    const late = f.tick()
    assert(!late.some((p) => p.id === 6551), 'an offline meal must not replay after login')
    assert(
        !late
            .filter((p) => p.id === 6517)
            .flatMap((p) => p.data.pet_infos?.pets ?? [])
            .some((p) => p.canteen_id === 30),
    )
    assert.equal(farm().backgroundUntil, login)
    assert.equal(farm().behind, true)
    assert.deepEqual(
        ranch().stores.map((x) => x.itemnum),
        [1, 1],
    )
    f.wait(1)
    f.tick()
    assert(!farm().behind)
    assert.equal(farm().backgroundUntil, undefined)
    assert.deepEqual(
        [100, 101, 102, 103].map((id) => f.build(id).crop_info.state_start_time),
        [login - 25, login - 15, login - 5, undefined],
    )
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 1)
    assert.equal(f.build(30).pet_canteen.food_value, 0)
    assert.equal(ranch().drops.length, 0)
    const before = structuredClone(ranch().stores)
    f.wait(720)
    f.tick()
    assert.deepEqual(ranch().stores, before)
    assert.equal(ranch().drops.length, 2)
    assert(!f.build(103).crop_info.seed_id)
})
test('orchard catch-up resumes from a capped pass and rolls back a failed home sync', () => {
    const f = orchard(1000),
        encode = protocol.encode
    try {
        const policy = f.game.homeAutomationPolicy
        f.game.homeAutomationPolicy = { ...policy, farm: { ...policy.farm, maxActionsPerPass: 1 } }
        f.wait(48 * 3600 + 15)
        const before = structuredClone(f.state().home)
        protocol.encode = function (name, ...args) {
            if (name === protocol.byId.get(6102).rsp) throw Error('orchard-home-sync')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.tick(), /orchard-home-sync/)
        assert.deepEqual(f.state().home, before)
        protocol.encode = encode
        f.tick()
        assert(f.state().home.automation.farm.behind)
        assert.equal(f.state().home.dnaTrees.roots[100].cycle, 1)
        assert.equal(f.state().home.automation.farm.from, before.dnaTrees.roots[100].ready - 86400)
        assert(
            Object.values(f.state().home.automation.labor).every(
                (row) => row.from <= f.state().home.automation.farm.from,
            ),
        )
        f.game.homeAutomationPolicy = policy
        f.wait(1)
        f.tick()
        assert(!f.state().home.automation.farm.behind)
        assert.equal(f.state().home.dnaTrees.roots[100].cycle, 2)
        assert.equal(f.state().home.cropOutcomes[104].cycle, 2)
        assert.equal(f.state().home.dnaTrees.revision, 1)
    } finally {
        protocol.encode = encode
        f.close()
    }
})

test('6118 interrupts watering without leaving a missing target on the farm house', (t) => {
    const f = fixture({ pets: farmers, seeds: 2, fields: 2 })
    t.after(() => f.close())
    f.farmers()
    f.call('FieldPlant', { plant_info: [100, 101].map((build_guid) => ({ build_guid, seed_id: WHEAT })) })
    const water = (build_guid) => f.call('FieldWater', { is_pet: true, build_guid })
    water(100)
    assert.equal(f.build(20).auto_info.water_target, 100)
    const frames = f.call('FieldUnplant', { u32: 100 })
    const home = lastHome(frames)
    assert.equal(home.home_builds.find((b) => b.guid === 20)?.auto_info.water_target, 0)
    assert.equal(f.build(20).auto_info.water_target, 0)
    assert.equal(f.build(20).auto_info.water_pet, f.guids.water)
    f.call('FieldClose', { field_id: 100 })
    water(101)
    const prior = structuredClone(f.build(101).crop_info)
    f.call('WaterFinish', { build_guid: 100, is_pet: true })
    assert.equal(f.build(20).auto_info.water_target, 101)
    assert.deepEqual(f.build(101).crop_info, prior)
    f.call('WaterFinish', { build_guid: 101, is_pet: true })
    assert.equal(f.build(20).auto_info.water_target, 0)
})

test('login drops a missing watering target but keeps a real worker and a new valid target', (t) => {
    const f = fixture({ pets: { water: farmers.water }, seeds: 1, fields: 1 })
    t.after(() => f.close())
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.water, work_type: 1002 })
    f.edit((s) => {
        s.home.builds.find((b) => b.guid === 20).auto_info.water_target = 13
    })
    const login = f.relogin()
    const house = lastHome(login).home_builds.find((b) => b.guid === 20)
    assert.equal(house.auto_info.water_target, 0)
    assert.equal(house.auto_info.water_pet, f.guids.water)
    assert.equal(f.build(20).auto_info.water_target, 0)
    f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: WHEAT }] })
    f.call('FieldWater', { is_pet: true, build_guid: 100 })
    const crop = structuredClone(f.build(100).crop_info)
    f.relogin()
    assert.equal(f.build(20).auto_info.water_target, 100)
    assert.deepEqual(f.build(100).crop_info, crop)
})

test('6156 withdrawal during watering releases both references and a late pet finish leaves manual watering intact', (t) => {
    const f = fixture({ pets: farmers, seeds: 2 })
    t.after(() => f.close())
    f.farmers()
    f.stock()
    const water = (build_guid) => f.call('FieldWater', { is_pet: true, build_guid })
    const finish = (build_guid) => f.call('WaterFinish', { is_pet: true, build_guid })
    f.call('FieldPlant', {
        is_pet: true,
        plant_info: [
            { build_guid: 100, seed_id: 0 },
            { build_guid: 101, seed_id: 0 },
        ],
    })
    water(100)
    assert.equal(f.build(20).auto_info.water_target, 100)
    const crop = structuredClone(f.build(100).crop_info)
    f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid: f.guids.water, work_type: 1002, out_hub: false })
    assert.equal(f.build(20).auto_info.water_pet, '0')
    assert.equal(f.build(20).auto_info.water_target, 0)
    assert.deepEqual(f.build(100).crop_info, { ...crop, water_pet: '0' })
    finish(100)
    f.call('FieldWater', { build_guid: 101, is_pet: false })
    finish(101)
    assert.equal(f.build(101).crop_info.is_player_water, true)
    f.call('WaterFinish', { build_guid: 101, is_pet: false })
    assert.equal(f.build(101).crop_info.is_player_water, false)
    assert.equal(f.state().home.manualWaterCount, 1)
})

test('day three observes an off-scene tree once in 10772, including a request that settles the farm before its timer', (t) => {
    const f = fixture({ pets: { plant: farmers.plant }, fields: 0, builds: [orchardField(100)] })
    t.after(() => f.close())
    const items = [{ itemtype: 3, itemid: 310975, itemnum: 1 }]
    f.edit((s) => {
        grantRewards(tables, s, items)
        s.activities[70001] = { opened: f.now() - 2 * 86400, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
        f.game.systemUnlocks.prepare(s)
        assert.equal(f.game.activities.nday(s, f.now()).target_infos.find((row) => row.id === 10305).progress, 0)
    })
    f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
    f.call('QuickOperateSeedStore', { build_guid: 20, items })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.wait(61)
    const before = structuredClone(f.state())
    const encode = protocol.encode
    try {
        protocol.encode = function (type, data, ...args) {
            if (
                type === protocol.byId.get(10772).rsp &&
                data.target_infos.some((row) => row.id === 10305 && row.state === 1)
            )
                throw Error('nday-tree-sync')
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => f.tick(), /nday-tree-sync/)
    } finally {
        protocol.encode = encode
    }
    assert.deepEqual(f.state(), before)
    // A remote edit settles the same pending work before changing the option.
    const packets = f.call('HomeFieldOptionSet', { option_setting: 2 })
    const targets = packets
        .filter((p) => p.id === 10772)
        .flatMap((p) => p.data.target_infos.filter((row) => row.id === 10305))
    assert.deepEqual(targets, [{ id: 10305, progress: 1, state: 1 }])
    assert.equal(f.state().activities[70001].nday_finished.filter((id) => id === 10305).length, 1)
    assert.equal(f.state().home.treePlantProgress.counts[310975].count, 1)
    assert(!f.tick().some((p) => p.id === 10772))
})
test('worker tree planting counts once through 6115, remote tick and offline login with atomic Journey progress', () => {
    const f = fixture({
        pets: { plant: farmers.plant },
        fields: 0,
        builds: [100, 101, 102, 103].map((id, i) => orchardField(id, i)),
    })
    const stock = (...ids) => {
        const items = ids.map((itemid) => ({ itemtype: 3, itemid, itemnum: 1 }))
        f.edit((s) => grantRewards(tables, s, items))
        f.call('QuickOperateSeedStore', { build_guid: 20, items })
    }
    const updates = (packets) => packets.filter((p) => p.id === 11880).flatMap((p) => p.data.journey_target ?? [])
    const has = (packets, id, count) =>
        updates(packets).some((t) => t.target_id === id && t.target_progress.some((p) => p.condition_val === count))
    const encode = protocol.encode
    try {
        f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: f.guids.plant })
        f.edit((s) => {
            // Login sends only visible Journey targets. Tab 2 requires the
            // chapter receipt, and 30111 opens at level 35 after 30110.
            s.player.basic_info.lv = 35
            s.journey.tasks[20000] = { claimed: true, complete: true }
            s.journey.claimRevision++
            s.home.cropOptions = 0
        })
        stock(310975, 311914, 311915)
        assert.equal(f.state().home.treePlantProgress, undefined)
        const planted = f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: 0 }] })
        assert.equal(f.build(100).crop_info.seed_id, 58)
        assert(has(planted, 2030110, 1))
        assert.equal(f.state().journey.targets[2030111].value, 1)
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.wait(61)
        const before = structuredClone(f.state())
        protocol.encode = function (type, data, ...args) {
            if (type === protocol.byId.get(11880).rsp && data.journey_target.some((t) => t.target_id === 2030109))
                throw Error('remote-tree-sync')
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => f.tick(), /remote-tree-sync/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        const remote = f.tick()
        assert.equal(remote.filter((p) => p.id === 11880).length, 1)
        assert(has(remote, 2030109, 2))
        assert.deepEqual(
            [101, 102].map((id) => f.build(id).crop_info.seed_id),
            [88, 89],
        )
        assert.equal(f.state().journey.targets[2030109].complete, true)
        assert.equal(f.state().journey.targets[2030106].value, 0)
        stock(310976)
        f.wait(65)
        const login = f.relogin()
        assert(has(login, 2030111, 2))
        assert.equal(f.build(103).crop_info.seed_id, 59)
        assert.equal(f.build(20).auto_info.seeds.length, 0)
        const counts = f.state().home.treePlantProgress.counts
        for (const item of [310975, 310976, 311914, 311915]) assert.equal(counts[item].count, 1)
        f.relogin()
        assert.deepEqual(f.state().home.treePlantProgress.counts, counts)
    } finally {
        protocol.encode = encode
        f.close()
    }
})

test('a sowing pet sends no seed and gets one from the farm house', () => {
    const f = fixture({ pets: farmers, seeds: 1 })
    try {
        f.farmers()
        const sow = (build_guid) => f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid, seed_id: 0 }] })
        sow(100)
        assert(!f.build(100).crop_info.seed_id, 'an empty seed box is not an error')
        f.stock()
        sow(100)
        assert.equal(f.build(100).crop_info.seed_id, 1)
        assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 0)
        f.call('FieldWater', { is_pet: true, build_guid: 100 })
        const crop = f.build(100).crop_info
        assert.equal(crop.water_pet, f.guids.water)
        f.call('WaterFinish', { is_pet: true, build_guid: 100 })
        assert.equal(f.build(100).crop_info.water_pet, '0')
        f.wait(crop.state_finish_time + crop.pre_cost_time - f.now())
        f.call('FieldHarvest', { is_pet: true, build_guid: 100 })
        assert.equal(total(f.build(20).auto_info.crops, 400101), 4)
        assert(!f.build(100).crop_info.seed_id)
    } finally {
        f.close()
    }
})

test('a stale farm labor type cannot spend seeds or meals offline and a qualified replacement starts at dispatch', (t) => {
    const f = fixture({
        pets: { plant: { ...farmers.plant, satiety_val: 11 }, replacement: farmers.plant },
        food: 100,
        seeds: 1,
        fields: 1,
    })
    t.after(() => f.close())
    const assign = (pet_guid) => f.call('ChoseAutoWorkPet', { build_guid: 20, pet_guid, work_type: 1001 })
    assign(f.guids.plant)
    f.stock()
    // Old assignment still points both ways but the available labor changed.
    f.edit((s) => {
        s.pets.find((p) => p.guid === f.guids.plant).labor_infos = [
            { labor_id: 6, labor_grade: 1 },
            { labor_id: 5, labor_grade: 0 },
        ]
    })
    f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: 0 }] })
    assert(!f.build(100).crop_info.seed_id)
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.wait(720)
    f.relogin()
    assert(!f.build(100).crop_info.seed_id)
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 1)
    assert.equal(f.build(30).pet_canteen.food_value, 100)
    assert.equal(f.pet('plant').satiety_val, 11)
    assert.equal(f.pet('plant').auto_state, 0)
    assert.equal(f.state().home.automation.labor[f.guids.plant], undefined)
    assert.equal(f.build(20).auto_info.plant_pet, f.guids.plant)
    assert.throws(() => assign(f.guids.plant), { code: ErrorCode.PetLaborNotMatch })
    const start = f.now()
    assign(f.guids.replacement)
    f.wait(60)
    f.tick()
    assert.equal(f.build(100).crop_info.state_start_time, start)
    assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 0)
    assert.equal(f.pet('plant').satiety_val, 11)
})
test('offline watering by one pet seals independent ordinary and fertile wheat rewards', (t) => {
    const f = fixture({ pets: farmers, seeds: 2, fields: 2 })
    t.after(() => f.close())
    f.edit((state) => {
        const fertile = state.home.builds.find((b) => b.guid === 101)
        fertile.build_id = tables.find('home_fieldtype', 3).homeBuildingId
        fertile.crop_info.field_type = 3
    })
    f.farmers()
    f.stock()
    f.luck(5000)
    f.disconnect()
    f.wait(30)
    f.relogin()
    const plans = f.state().home.cropOutcomes
    assert.equal(total(plans[100].rewards, 400101), 4)
    assert.equal(total(plans[101].rewards, 400101), 5)
    assert.equal(plans[101].started - plans[100].started, 20)
})

test('offline harvest refreshes the seed choice when a higher star enters the same box', (t) => {
    const f = fixture({ pets: farmers, seeds: 2, fields: 1 })
    t.after(() => f.close())
    f.farmers()
    f.stock()
    f.call('HomeFieldOptionSet', { option_setting: 6 })
    // Hit the 2000/10000 wheat upgrade without also saving the sown seed.
    f.luck(1500)
    f.disconnect()
    f.wait(900)
    f.relogin()
    assert.equal(f.build(100).crop_info.seed_id, 2)
    const box = f.build(20).auto_info
    assert.equal(total(box.seeds, WHEAT), 1)
    assert.equal(total(box.seeds, 310002), 0)
    assert.equal(total(box.crops, 310002), 0)
})

test('assigned farmers keep working while the player is offline', () => {
    const f = fixture({ pets: farmers, seeds: 5 })
    try {
        f.farmers()
        f.stock()
        // At home the client drives the pets; the server must not double them.
        f.wait(3600)
        f.tick()
        assert(!f.build(100).crop_info.seed_id)
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.wait(6 * 3600)
        f.relogin()
        const house = f.build(20).auto_info
        assert.equal(total(house.seeds, WHEAT), 0)
        assert(house.crops.length > 0)
        for (const guid of [100, 101, 102]) assert(!f.build(guid).crop_info.seed_id)
        assert(f.pet('harvest').satiety_val < 100)
        const reward = f.call('GetAutoWorkCropReward', { u32: 20 }).find((p) => p.id === 6157).data
        assert(reward.reward.rewards.length > 0)
        assert.equal(f.build(20).auto_info.crops.length, 0)
    } finally {
        f.close()
    }
})

test('disconnect starts background farming at departure without replaying time in the home scene', () => {
    const f = fixture({ pets: farmers, seeds: 3, fields: 1 })
    try {
        f.farmers()
        f.stock()
        f.wait(3600)
        f.tick()
        assert(!f.build(100).crop_info.seed_id)
        f.wait(1800)
        const left = f.now()
        f.disconnect()
        f.wait(5)
        f.relogin()
        assert.equal(f.build(100).crop_info.state_start_time, left)
        assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 2)
        assert.equal(f.build(20).auto_info.crops?.length ?? 0, 0)
    } finally {
        f.close()
    }
})

test('remote seed deposit cannot retroactively fund a background crop', () => {
    const f = fixture({ pets: farmers, seeds: 3, fields: 1 })
    try {
        f.farmers()
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.wait(1)
        f.tick()
        f.wait(300)
        const stocked = f.now()
        f.stock()
        f.wait(60)
        f.tick()
        assert.equal(f.build(100).crop_info.state_start_time, stocked)
        assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 2)
    } finally {
        f.close()
    }
})

test('farm house and pet table pages work from another scene', () => {
    const f = fixture({ pets: farmers, seeds: 2, food: 5 })
    try {
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.farmers()
        f.stock()
        assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 2)
        f.call('AddPetFood', { build_guid: 30, operate_type: 0, items: [{ itemid: 306000, itemnum: 1 }] })
        assert.equal(f.build(30).pet_canteen.food_value, 4)
        f.call('HomeFieldOptionSet', { option_setting: 2 })
        assert.throws(
            () => f.call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: WHEAT }] }),
            (error) => error.code === ErrorCode.PlayerNotInHome,
        )
    } finally {
        f.close()
    }
})

test('6509 breaks equal logging grade ties without restarting an active collection clock', (t) => {
    const worker = () => ({
        lv: 1,
        base_lv: 1,
        labor_infos: [{ labor_id: 3, labor_grade: 20, upper_labor_grade: 20, labor_exp: 0 }],
    })
    const f = fixture({ pets: { first: worker(), second: worker() } })
    t.after(() => f.close())
    f.edit((s) => {
        syncLinkPower(tables, s)
        grantRewards(tables, s, [{ itemtype: 3, itemid: 402001, itemnum: 2 }])
    })
    const guid = f.state().home.builds.find((b) => b.build_id === LUMBER.id).guid
    const upgrade = () => f.call('LvUpPet', { pet_id: f.guids.second, items: [{ item_id: 402001, item_num: 1 }] })
    const clock = () => f.state().home.collectionProduction[guid].clocks.find((c) => c.product === 131000101)
    const start = f.now()
    const packets = upgrade()
    const beforeAck = packets.slice(
        0,
        packets.findIndex((p) => p.id === 6509),
    )
    assert(packets.some((p) => p.id === 6509))
    assert(f.pet('second').lv > f.pet('first').lv)
    assert.equal(lastHome(beforeAck).home_builds.find((b) => b.guid === guid).station_pet_guid, f.guids.second)
    const profile = beforeAck
        .filter((p) => p.id === 6517)
        .flatMap((p) => p.data.pet_infos.pets)
        .find((p) => p.guid === f.guids.second)
    assert.equal(profile.work_build, guid)
    assert.equal(profile.labor_infos.find((info) => info.labor_id === 3).labor_grade, 20)
    const drop = tables.find('home_drop', tables.find('products_collection', 131000101).homeDropId)
    const seconds = Math.floor(drop.dropTime * (1 - tables.find('home_labor_efficiency', 20).GatherTimeReduct / 10000))
    assert.equal(clock().next, start + seconds)
    f.wait(5)
    upgrade()
    assert(f.pet('second').lv > profile.lv)
    assert.equal(clock().next, start + seconds)
    assert.equal(clock().seconds, seconds)
    f.wait(seconds - 5)
    f.tick()
    const stock = f.build(guid).collect_build_data.items.find((x) => x.source_product_id === 131000101)
    assert.equal(stock.item_num, drop.minValue)
})

test('idle hub pets staff a running queue, follow the client ranking and leave when it ends', () => {
    const f = fixture({
        pets: {
            weak: { labor_infos: [{ labor_id: 1, labor_grade: 2 }] },
            strong: { labor_infos: [{ labor_id: 1, labor_grade: 9 }] },
            other: { labor_infos: [{ labor_id: 3, labor_grade: 30 }] },
        },
        builds: [smelter],
        food: 50,
    })
    try {
        f.edit((s) =>
            grantRewards(tables, s, [
                { itemtype: 3, itemid: 303000, itemnum: 30 },
                { itemtype: 3, itemid: 350006, itemnum: 30 },
            ]),
        )
        const recipe = tables.find('products', 304001)
        const locked = (packets, guid) =>
            packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => p.data.pet_infos?.pets ?? [])
                .findLast((pet) => pet.guid === guid)?.station_lock
        f.edit((s) => {
            s.taskRecords.push({ task_id: 11010, count: 1, time: 1 })
            s.home.productionJobs = {
                200: [
                    {
                        guid: 1,
                        productId: recipe.id,
                        count: 2,
                        claimed: 0,
                        start: f.now(),
                        seconds: recipe.time,
                        costs: [{ itemtype: 3, itemid: 303000, itemnum: 3 }],
                        rewards: [{ itemtype: 3, itemid: 353000, itemnum: 1 }],
                        reportedDone: 0,
                    },
                ],
            }
            s.home.nextProductGuid = 2
        })
        const packets = f.call('SetHomeName', { name: Buffer.from('a').toString('base64') })
        assert.equal(f.build(200).station_pet_guid, f.guids.strong)
        assert.equal(f.pet('strong').work_build, 200)
        assert.equal(locked(packets, f.guids.strong), false)
        // Choosing the same pet pins it; choosing it again unpins it.
        const pinned = f.call('PetStationed', { build_type: 1, build_guid: 200, pet_guid: f.guids.strong })
        assert.equal(locked(pinned, f.guids.strong), true)
        assert.equal(f.state().home.automation.free[200], undefined)
        f.call('PetStationed', { build_type: 1, build_guid: 200, pet_guid: f.guids.strong })
        assert.equal(f.state().home.automation.free[200], f.guids.strong)
        f.wait(3600)
        f.tick()
        assert.equal(f.build(200).station_pet_guid, '0')
        assert.equal(f.pet('strong').work_status, 7)
    } finally {
        f.close()
    }
})

test('legacy pause policy uses satiety, eats from the table, stops when hungry and resumes after feeding', () => {
    const f = fixture({ legacyPause: true, pets: { cutter: { labor_infos: [{ labor_id: 3, labor_grade: 1 }] } } })
    try {
        // Every new home already owns a wood station.
        const wood = f.state().home.builds.find((row) => row.build_id === LUMBER.id).guid
        f.call('SetHomeName', { name: Buffer.from('b').toString('base64') })
        assert.equal(f.build(wood).station_pet_guid, f.guids.cutter)
        const rate = Number(
            String(
                tables.get('home_labor_capacity').find((row) => row.laborCapacityId === LUMBER.petCapacity)
                    .satietyScore,
            ).split('|')[0],
        )
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.wait(rate * 10)
        f.tick()
        assert.equal(f.pet('cutter').satiety_val, 90)
        f.wait(rate * 200)
        f.relogin()
        assert.equal(f.pet('cutter').satiety_val, 0)
        assert.equal(f.pet('cutter').work_pause, true)
        const stopped = f.build(wood).collect_build_data.items.reduce((sum, item) => sum + item.item_num, 0)
        f.wait(rate * 20)
        f.relogin()
        assert.equal(
            f.build(wood).collect_build_data.items.reduce((sum, item) => sum + item.item_num, 0),
            stopped,
        )
        f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 306000, itemnum: 40 }]))
        f.call('AddPetFood', { build_guid: 30, operate_type: 1, items: [{ itemid: 306000, itemnum: 40 }] })
        assert.equal(f.pet('cutter').work_pause, false)
        assert.equal(f.pet('cutter').satiety_val, 40)
        assert.equal(f.build(30).pet_canteen.food_value, 0)
        f.wait(rate * 5)
        f.relogin()
        assert(f.build(wood).collect_build_data.items.reduce((sum, item) => sum + item.item_num, 0) > stopped)
    } finally {
        f.close()
    }
})

test('smelter technology returns the actual ore once through 6111 even when charcoal is cheaper', () => {
    const f = fixture({
        pets: { smith: { labor_infos: [{ labor_id: 1, labor_grade: 1 }] } },
        builds: [{ ...smelter, build_id: 20201 }],
        technology: { 11030: 1, 11052: 1 },
    })
    try {
        const bag = (id) => total(f.state().player.sbag_infos.items, id)
        f.edit((s) =>
            grantRewards(tables, s, [
                { itemtype: 3, itemid: 303004, itemnum: 3 },
                { itemtype: 3, itemid: 350006, itemnum: 1 },
            ]),
        )
        const ore = bag(303004),
            charcoal = bag(350006)
        f.luck(0)
        f.call('ProductStart', { build_guid: 200, product_id: 304003, count: 1 })
        assert.equal(bag(303004), ore - 3)
        assert.equal(bag(350006), charcoal - 1)
        f.wait(60)
        f.tick()
        const job = f.state().home.productionJobs[200][0]
        assert.deepEqual(job.bonusRewards, [{ itemtype: 3, itemid: 303004, itemnum: 1 }])
        f.luck(9999)
        const take = () =>
            f.call('ProductFinish', { guid: 200, is_all: true }).find((p) => p.id === 6111).data.reward.rewards
        const rewards = take()
        assert.equal(total(rewards, 353002), 1)
        assert.equal(total(rewards, 303004), 1)
        assert.equal(total(rewards, 350006), 0)
        assert.equal(bag(303004), ore - 2)
        assert.equal(bag(350006), charcoal - 1)
        assert.equal(f.state().home.craftCounts[304003], 1)
        assert.throws(take, { code: ErrorCode.HomeBuildFinishNone })
        assert.equal(bag(303004), ore - 2)
        assert.equal(f.state().home.craftCounts[304003], 1)
    } finally {
        f.close()
    }
})
test('handwork refund uses only configured basic inputs and never rolls for processed goods alone', () => {
    const job = (costs) => ({
        count: 1,
        claimed: 0,
        bonusThrough: 0,
        start: 1,
        seconds: 5,
        costs: costs.map(([itemid, itemnum]) => ({ itemtype: 3, itemid, itemnum })),
        rewards: [],
    })
    const jobs = [
        job([
            [350000, 10],
            [353016, 10],
        ]),
        job([
            [317001, 20],
            [300000, 10],
        ]),
        job([
            [303000, 15],
            [301000, 1],
        ]),
    ]
    const state = {
        home: {
            builds: [{ guid: 1, build_id: 10000 }],
            productionJobs: { 1: jobs },
            technology: { levels: { 10055: { level: 1 } } },
        },
    }
    let rolls = 0
    sealProductionBonuses(tables, state, 10, () => {
        rolls++
        return 0
    })
    assert.equal(rolls, 2)
    assert.equal(jobs[0].bonusRewards, undefined)
    assert.equal(jobs[1].bonusRewards[0].itemid, 300000)
    assert.equal(jobs[2].bonusRewards[0].itemid, 301000)
    assert.equal(
        sealProductionBonuses(tables, state, 11, () => assert.fail('rerolled')),
        false,
    )
})

test('talent prefers paid listed ore independently, preserves sealed charcoal and falls back to mill grain', () => {
    const item = (itemid, itemnum) => ({ itemtype: 3, itemid, itemnum })
    const smelt = {
        productId: 304003,
        count: 2,
        claimed: 0,
        start: 1,
        seconds: 12,
        bonusThrough: 1,
        costs: [item(350006, 1), item(303004, 3)],
        bonusRewards: [item(350006, 1)],
        rewards: [item(353002, 1)],
    }
    const mill = {
        productId: 400101,
        count: 1,
        claimed: 0,
        start: 1,
        seconds: 5,
        bonusThrough: 0,
        costs: [item(400101, 3)],
        rewards: [item(1400101, 1)],
    }
    const state = {
        pets: [
            { guid: '11', talent_id: [30030230] },
            { guid: '12', talent_id: [30060130] },
        ],
        home: {
            builds: [
                { guid: 1, build_id: 20201, station_pet_guid: '11' },
                { guid: 2, build_id: 20141, station_pet_guid: '12' },
            ],
            productionJobs: { 1: [smelt], 2: [mill] },
            technology: { levels: { 11052: { level: 1 } } },
        },
    }
    const rolls = [499, 199, 199]
    assert.equal(
        sealProductionBonuses(tables, state, 25, () => rolls.shift()),
        true,
    )
    assert.deepEqual(rolls, [])
    assert.deepEqual(smelt.bonusRewards, [item(350006, 1), item(303004, 2)])
    assert.deepEqual(mill.bonusRewards, [item(400101, 1)])
    assert.equal(
        sealProductionBonuses(tables, state, 26, () => assert.fail('rerolled')),
        false,
    )
})

test('pet and technology bonuses change growth, seeds, output, materials and satiety cost', () => {
    const f = fixture({
        pets: {
            ...farmers,
            plant: { ...farmers.plant, talent_id: [10010330] },
            water: { ...farmers.water, talent_id: [10020330] },
            smith: { labor_infos: [{ labor_id: 1, labor_grade: 1 }], talent_id: [30030230] },
        },
        seeds: 2,
        builds: [smelter],
        technology: { 10024: 1, 11052: 1 },
    })
    try {
        f.farmers()
        f.stock()
        f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: 0 }] })
        f.call('FieldWater', { is_pet: true, build_guid: 100 })
        // 300 s and 600 s, less 10% (sower), 10% (waterer) and 1% (ability).
        const crop = f.build(100).crop_info
        assert.deepEqual([crop.grow_cost_time, crop.pre_cost_time], [237, 474])
        f.luck(0)
        f.call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 101, seed_id: 0 }] })
        assert.equal(total(f.build(20).auto_info.seeds, WHEAT), 1, 'the lucky sower keeps the seed')
        f.edit((s) => {
            s.home.productionJobs = {
                200: [
                    {
                        guid: 1,
                        productId: 304001,
                        count: 1,
                        claimed: 0,
                        start: f.now(),
                        seconds: 3,
                        costs: [
                            { itemtype: 3, itemid: 303000, itemnum: 3 },
                            { itemtype: 3, itemid: 350006, itemnum: 1 },
                        ],
                        rewards: [{ itemtype: 3, itemid: 353000, itemnum: 1 }],
                        reportedDone: 0,
                    },
                ],
            }
            s.home.nextProductGuid = 2
        })
        f.call('SetHomeName', { name: Buffer.from('c').toString('base64') })
        f.wait(60)
        f.tick()
        const reward = f.call('ProductFinish', { guid: 200, is_all: true }).find((p) => p.id === 6111).data
            .reward.rewards
        // One product, one extra from technology, one material from technology
        // and one from the pet that worked at the smelter.
        assert.equal(total(reward, 353000), 2)
        assert.equal(total(reward, 303000), 2)
    } finally {
        f.close()
    }
})
