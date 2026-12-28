import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { initializeFruitTreeStars, recordFruitTreeHarvest } from '../src/fruit-tree-stars.js'
import { grantRewards } from '../src/rewards.js'
import { ensureHomeFarmHouses } from '../src/home.js'
import { gridAnchor } from '../src/home-grid.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'

test('LOCAL fruit stars preserve unknown experience, stop at maximum and pause unknown target conditions without guessing', () => {
    const tables = new Tables(configuration().tables),
        state = { player: { basic_info: { id: 1 } }, home: { level: 29 } },
        legacy = { guid: 1, crop_info: { seed_id: 58, fruit_tree_exp: 25 } },
        maximum = { guid: 2, crop_info: { seed_id: 62 } },
        current = { guid: 3, crop_info: { seed_id: 58 } },
        adapter = {
            validate: () => assert.fail('unknown condition must not be authorized'),
            apply: () => assert.fail('no admitted upgrade'),
        },
        noDraw = () => assert.fail('this source must not draw experience')
    initializeFruitTreeStars(tables, state, legacy)
    assert.equal(state.home.fruitTreeStars.roots[1].suspended, 'legacy-experience')
    assert.equal(recordFruitTreeHarvest(tables, state, legacy, 1, noDraw, adapter), false)
    assert.equal(legacy.crop_info.fruit_tree_exp, 25)
    initializeFruitTreeStars(tables, state, maximum, true)
    assert.equal(recordFruitTreeHarvest(tables, state, maximum, 1, noDraw, adapter), false)
    initializeFruitTreeStars(tables, state, current, true)
    recordFruitTreeHarvest(tables, state, current, 1, () => 0, adapter)
    assert.equal(current.crop_info.fruit_tree_exp, 72)
    assert.equal(recordFruitTreeHarvest(tables, state, current, 1, noDraw, adapter), false)
    const unknown = {
        find: (name, id) =>
            name === 'home_seeds' && id === 59
                ? { ...tables.find(name, id), upgradeCondition: '999999#1' }
                : tables.find(name, id),
    }
    state.home.fruitTreeStars.roots[3].exp = 9990
    recordFruitTreeHarvest(unknown, state, current, 2, () => 0, adapter)
    assert.equal(current.crop_info.seed_id, 58)
    assert.equal(current.crop_info.fruit_tree_exp, 10000)
    assert.equal(state.home.fruitTreeStars.roots[3].pending, true)
    recordFruitTreeHarvest(unknown, state, current, 3, noDraw, adapter)
    assert.equal(current.crop_info.fruit_tree_exp, 10000)
    state.home.fruitTreeStars = null
    assert.equal(recordFruitTreeHarvest(tables, state, current, 4, noDraw, adapter), false)
    assert.strictEqual(state.home.fruitTreeStars, null)
})

function fixture(name, file) {
    const old = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    try {
        return petModelFixture(name, file)
    } finally {
        if (old === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = old
    }
}
test('v5 manual and worker harvests grant stars atomically, level changes preserve old cycles and DNA seed pity, and removal starts fresh', () => {
    const name = 'fruit-tree-stars-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/fruit-star-current-', import.meta.url))),
        file = directory + '/private.sqlite'
    let now = 1800000000,
        f = fixture(name, file),
        worker
    const clock = () => {
            f.game.clock = () => now
        },
        state = () => f.state(),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        field = (guid) => state().home.builds.find((b) => b.guid === guid),
        star = (guid) => state().home.fruitTreeStars.roots[guid],
        dna = () => state().home.dnaTrees.roots[100],
        ordinary = () => state().home.cropOutcomes[110],
        saved = () => committedPlayer(f.store, f.session.id),
        stock = (id) =>
            state()
                .player.sbag_infos.items.filter((i) => i.itemid === id)
                .reduce((n, i) => n + i.itemnum, 0),
        seedItem = (id) => f.tables.get('common_item').find((r) => r.type === 310 && r.subId === id).id
    clock()
    try {
        assert.equal(f.store.layoutVersion, 5)
        edit((s) => {
            s.player.basic_info.lv = 40
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            // Qualification/near-threshold checkpoints, not claimed gameplay
            // history: exercise one real harvest and one real home-level edge.
            const total = f.tables
                .get('home_level')
                .filter((r) => r.id < 29)
                .reduce((n, r) => n + BigInt(r.exp), 0n)
            Object.assign(s.home, {
                level: 29,
                exp: 0,
                experienceVersion: 1,
                experienceTotal: String(total),
                levelRewardedThrough: 29,
            })
            let attr = s.player.attr_infos.attrs.find((r) => r.attr_id === 1003)
            if (!attr) s.player.attr_infos.attrs.push((attr = { attr_id: 1003 }))
            attr.attr_val = String(total)
            const type = f.tables.find('home_fieldtype', 3),
                building = f.tables.find('home_building', type.homeBuildingId),
                group = f.tables.get('home_building_group').find((r) => r.groupId === building.groupId)
            for (let i = 0; i < 6; i++)
                s.home.builds.push({
                    guid: i >= 4 ? 110 + i - 4 : 100 + i,
                    build_id: building.id,
                    build_type: group.type,
                    status: 1,
                    locate: {
                        block_id: 102,
                        anchor: gridAnchor(
                            i >= 4 ? -40 + (i - 4) * 4 : -50 + (i % 2) * 2,
                            i >= 4 ? 10 : 10 + Math.floor(i / 2) * 2,
                        ),
                        direction: 0,
                    },
                    crop_info: { field_type: 3, water_num: type.waterMax, water_max: type.waterMax },
                })
            const hut = f.tables
                .get('home_building')
                .find((r) => f.tables.get('home_building_group').some((g) => g.groupId === r.groupId && g.type === 16))
            s.home.builds.push({
                guid: 20,
                build_id: hut.id,
                build_type: 16,
                status: 1,
                locate: { block_id: 101, anchor: gridAnchor(-50, -10), direction: 0 },
            })
            ensureHomeFarmHouses(f.tables, s)
            const labor = f.tables.get('home_labor_capacity').find((r) => r.laborCapacityId === 1003).laborType,
                profile = f.tables
                    .get('pet_home_talent')
                    .find(
                        (r) =>
                            String(r.laborType).split('|').map(Number).includes(labor) &&
                            f.tables.find('pet', r.id) &&
                            petModelEligibility(f.tables, r.id).eligible,
                    )
            grantRewards(f.tables, s, [
                { itemtype: 3, itemid: seedItem(58), itemnum: 1 },
                { itemtype: 3, itemid: seedItem(59), itemnum: 1 },
                { itemtype: 3, itemid: seedItem(84), itemnum: 2 },
                { itemtype: 5, itemid: profile.id, itemnum: 1 },
            ])
            worker = s.pets.find((r) => r.config_id === profile.id).guid
        })
        f.call('EnterHome', { creator_id: f.session.id })
        f.call('FieldPlant', {
            plant_info: [
                { build_guid: 110, seed_id: seedItem(59) },
                { build_guid: 111, seed_id: seedItem(58) },
                { build_guid: 100, seed_id: seedItem(84), follower_build_guids: [101, 102, 103] },
            ],
        })
        const planting = structuredClone(state().home.treePlantProgress)
        assert(planting)
        assert.equal(star(100).exp, 0)
        f.call('FieldWater', { build_guid: 110 })
        // This check compares the original normal awards before and after
        // promotion. Keep its independent surprise roll outside the hit range.
        const initialRng = f.game.rng
        f.game.rng = (min, max) => (max === undefined && min === 10000 ? 9999 : initialRng(min, max))
        f.call('FieldWater', { build_guid: 111 })
        f.game.rng = initialRng
        f.call('FieldWater', { build_guid: 100 })
        const first = structuredClone(ordinary())
        edit((s) => {
            s.home.fruitTreeStars.roots[110].exp = 9940
            s.home.builds.find((b) => b.guid === 110).crop_info.fruit_tree_exp = 9940
            s.home.fruitTreeStars.roots[100].exp = 980
            s.home.builds.find((b) => b.guid === 100).crop_info.fruit_tree_exp = 980
            s.home.fruitTreeStars.roots[111].exp = 9928
            s.home.builds.find((b) => b.guid === 111).crop_info.fruit_tree_exp = 9928
        })
        now = first.ready
        f.call('FieldHarvest', { build_guid: 110 })
        const directPlan = structuredClone(state().home.cropOutcomes[111]),
            direct = f.call('FieldHarvest', { build_guid: 111 }),
            directEntry = f.protocol.byName.get('CSProtoFieldHarvest'),
            directResult = f.protocol.decode(directEntry.rsp, direct.find((p) => p.id === directEntry.id).payload),
            amounts = (rows) => rows.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum }))
        assert.deepEqual(amounts(directResult.reward.rewards), amounts(directPlan.rewards))
        assert.deepEqual(directResult.drop_ids, directPlan.drop_ids)
        assert.equal(
            field(111).crop_info.seed_id,
            59,
            'an eligible harvest promotes directly before beginning the next cycle',
        )
        assert.equal(star(111).exp, 0)
        assert.equal(state().home.cropOutcomes[111].seed_id, 59)
        assert.equal(star(110).exp, 10000)
        assert.equal(star(110).pending, true)
        assert.equal(field(110).crop_info.seed_id, 59, 'checks target60 condition, not current59 empty condition')
        const second = structuredClone(ordinary()),
            plantingAfter = structuredClone(state().home.treePlantProgress)
        assert.deepEqual(plantingAfter, planting)
        assert.throws(() => f.call('FieldHarvest', { build_guid: 110 }), /not ready/)

        now = dna().ready
        f.game.tickRaw(f.session.id, f.session)
        const seal = structuredClone(dna().generated),
            item = seal.rewards[0].itemid,
            beforeStock = stock(item)
        f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1003, pet_guid: worker })
        const request = { build_guids: [100], is_pet: true },
            entry = f.protocol.byName.get('CSProtoFieldHarvestList'),
            encode = f.protocol.encode
        const before = structuredClone(state()),
            disk = saved()
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('fruit-star-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('FieldHarvestList', request), /fruit-star-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        f.store.db.exec(
            "CREATE TRIGGER fail_fruit_star BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'fruit-star-sql'); END",
        )
        try {
            assert.throws(() => f.call('FieldHarvestList', request), /fruit-star-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_fruit_star')
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        const packets = f.call('FieldHarvestList', request)
        assert.equal(stock(item), beforeStock, 'worker stores reward before warehouse claim')
        assert.equal(star(100).exp, 1000)
        assert.equal(star(100).pending, true)
        assert.equal(field(100).crop_info.seed_id, 84)
        const homeSync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoHomeSync').id)
        assert.equal(
            f.protocol
                .decode(f.protocol.byName.get('CSProtoHomeSync').rsp, homeSync.payload)
                .home_builds.find((b) => b.guid === 100).crop_info.fruit_tree_exp,
            1000,
        )
        const experienceBeforeClaim = structuredClone(state().home.fruitTreeStars),
            quality = structuredClone(state().home.dnaTrees.counters)
        f.call('GetAutoWorkCropReward', { u32: 20 })
        assert.equal(stock(item), beforeStock + 1)
        assert.deepEqual(state().home.fruitTreeStars, experienceBeforeClaim, 'claim is not a second harvest')
        const dnaReady = dna().ready,
            oldRoot = structuredClone(dna()),
            required = f.tables.find('home_level', 29).exp
        f.call('GMCommand', modelCommand('give', [10, 1003, required]))
        assert.equal(state().home.level, 30)
        assert.equal(field(110).crop_info.seed_id, 60)
        assert.equal(field(100).crop_info.seed_id, 85)
        assert.equal(star(100).exp, 0)
        assert.equal(star(110).exp, 0)
        assert.deepEqual(ordinary(), second, 'pending upgrade does not reroll the current sealed cycle')
        assert.equal(state().home.perennialCrops[110].cycle_seed_id, 59)
        assert.equal(dna().cycle_seed_id, 84)
        assert.equal(dna().ready, dnaReady)
        assert.equal(dna().entropy, oldRoot.entropy)
        assert.deepEqual(state().home.dnaTrees.counters, quality, 'upgrading does not transfer or reset quality rights')
        assert.deepEqual(state().home.treePlantProgress, planting)
        assert.equal(saved().persisted.home.fruitTreeStars.roots[100].seed_id, 85)
        f.store.close()
        f = fixture(name, file)
        clock()
        f.call('EnterHome', { creator_id: f.session.id })
        assert.equal(dna().cycle_seed_id, 84)
        assert.deepEqual(ordinary(), second)
        now = dnaReady
        f.game.tickRaw(f.session.id, f.session)
        assert.deepEqual(
            state().home.dnaTrees.counters[85],
            quality[85],
            'old active cycle still uses the old seed pity',
        )
        f.call('FieldHarvest', { build_guid: 100 })
        assert.equal(star(100).exp, 20, 'old cycle keeps its EXP draw parameters until the next cycle')
        assert.equal(dna().cycle_seed_id, undefined)
        assert.equal(dna().seed_id, 85)
        const qualityAfter = structuredClone(state().home.dnaTrees.counters)
        f.call('FieldUnplant', { u32: 100 })
        assert.equal(state().home.fruitTreeStars.roots[100], undefined)
        f.call('FieldPlant', {
            plant_info: [{ build_guid: 100, seed_id: seedItem(84), follower_build_guids: [101, 102, 103] }],
        })
        assert.equal(star(100).exp, 0)
        assert.deepEqual(state().home.dnaTrees.counters, qualityAfter, 'replanting does not refund quality progress')
    } finally {
        f.store.close()
    }
})
