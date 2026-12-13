import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { CombatLayout } from '../src/combat-layout.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { ensureHomeFarmHouses } from '../src/home.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import {
    dnaTreeDefinition,
    planDnaFruit,
    refreshDnaTrees,
    dnaTreesDue,
    prepareDnaTrees,
} from '../src/dna-fruit-trees.js'
import { ErrorCode } from '../src/error-codes.js'

test('DNA fruit policy uses actual three quality pools, resets pity and retains every configured mapped candidate', () => {
    const f = petModelFixture('dna-fruit-quality-components')
    try {
        const d = dnaTreeDefinition(f.tables, f.tables.find('home_seeds', 83)),
            draw = (values) => {
                let i = 0
                return (max) => {
                    const n = values[i++]
                    assert(n >= 0 && n < max)
                    return n
                }
            }
        assert.deepEqual(
            Object.values(d.grades).map((r) => r.length),
            [34, 34, 34],
        )
        const gold = planDnaFruit(d, { version: 1, gold: 9999, purple: 4 }, draw([0, 0]))
        assert.equal(gold.rarity, 5)
        assert.deepEqual(gold.next, { version: 1, gold: 50, purple: 0 })
        const purple = planDnaFruit(d, undefined, draw([9999, 0, 0, 0]))
        assert.equal(purple.rarity, 4)
        assert.deepEqual(purple.next, { version: 1, gold: 75, purple: 0 })
        const blue = planDnaFruit(d, undefined, draw([9999, 9999, 0, 50]))
        assert.equal(blue.rarity, 3)
        assert.deepEqual(blue.next, { version: 1, gold: 125, purple: 1 })
        for (const p of [gold, purple, blue]) {
            const feed = f.tables.find('pet_feed_item', p.choice.itemid)
            assert.equal(feed.dnaParam, p.choice.dna_id)
            assert.equal(feed.homedropId, p.choice.drop_id)
            assert.equal(f.tables.find('pet_dna', feed.dnaParam).rarity, p.rarity)
        }
        assert.throws(() => planDnaFruit(d, undefined, () => -1), { code: ErrorCode.InvalidLogic })
    } finally {
        f.store.close()
    }
})

test('DNA fruit current protocol reserves footprints, matures once in stable order, pays manual and worker harvests and preserves cold results', () => {
    const name = 'dna-fruit-tree-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-dna-tree-')), 'private.sqlite')
    let f = petModelFixture(name, file),
        now = 1800000000,
        worker
    f.game.clock = () => now
    const state = () => f.state(),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        field = (guid) => state().home.builds.find((b) => b.guid === guid),
        root = (guid) => state().home.dnaTrees.roots[guid],
        stock = (id) =>
            state()
                .player.sbag_infos.items.filter((i) => i.itemid === id)
                .reduce((n, r) => n + r.itemnum, 0),
        sql = () => {
            const id = f.session.id
            const row = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(id)
            const persisted = JSON.parse(row.state)
            // Check the committed rows, never the pending gameplay draft.
            if (f.store.layoutVersion === 5) new CombatLayout(f.store.db).restore(id, row, persisted, false)
            return { ...row, persisted }
        }
    try {
        edit((s) => {
            s.player.basic_info.lv = 40
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            const type = f.tables.find('home_fieldtype', 3),
                building = f.tables.find('home_building', type.homeBuildingId),
                group = f.tables.get('home_building_group').find((r) => r.groupId === building.groupId)
            for (let i = 0; i < 8; i++)
                s.home.builds.push({
                    guid: 100 + i,
                    build_id: building.id,
                    build_type: group.type,
                    status: 1,
                    locate: {
                        block_id: 102,
                        anchor: gridAnchor(-50 + (i % 2) * 2 + Math.floor(i / 4) * 6, 10 + (Math.floor(i / 2) % 2) * 2),
                        direction: 0,
                    },
                    crop_info: { field_type: 3, water_num: type.waterMax, water_max: type.waterMax },
                })
            const house = f.tables
                .get('home_building')
                .find((r) => f.tables.get('home_building_group').some((g) => g.groupId === r.groupId && g.type === 16))
            s.home.builds.push({
                guid: 20,
                build_id: house.id,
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
            const granted = grantRewards(f.tables, s, [
                { itemtype: 3, itemid: 310970, itemnum: 3 },
                { itemtype: 5, itemid: profile.id, itemnum: 1 },
            ])
            worker = granted.find((r) => r.itemtype === 5).guid
        })
        f.call('EnterHome', { creator_id: f.session.id })
        const entropyRng = f.game.rng
        f.game.rng = (max) => max - 1
        const seeds = stock(310970),
            plant = {
                plant_info: [
                    { build_guid: 100, seed_id: 310970, follower_build_guids: [101, 102, 103] },
                    { build_guid: 104, seed_id: 310970, follower_build_guids: [105, 106, 107] },
                ],
            }
        f.call('FieldPlant', plant)
        assert.equal(stock(310970), seeds - 2)
        assert.equal(field(101).crop_info.main_build_guid, 100)
        assert.deepEqual(field(100).crop_info.follower_build_guids, [101, 102, 103])
        f.call('FieldWater', { build_guid: 100 })
        assert.equal(root(100).ready - now, 48 * 3600)
        assert.equal(root(100).generated, undefined)
        assert.equal(field(100).crop_info.dna_fruit_drop_result, undefined, 'no future fruit visual before maturation')
        now++
        f.call('FieldWater', { build_guid: 104 })
        const entitlement = structuredClone(root(100)),
            firstReady = root(100).ready
        f.call('FieldReplant', {
            main_build: { guid: 100, locate: { ...field(100).locate, anchor: gridAnchor(-30, 10) } },
            follower_builds: [101, 102, 103].map((guid, i) => ({
                guid,
                locate: {
                    ...field(guid).locate,
                    anchor: gridAnchor(-30 + (i === 0 || i === 2 ? 2 : 0), 10 + (i >= 1 ? 2 : 0)),
                },
            })),
        })
        assert.deepEqual(root(100), entitlement, 'transplant retains cycle entropy and deadline')
        now = field(100).crop_info.fruit_grow_finish_water_time + 28801
        f.game.tickRaw(f.session.id, f.session)
        assert.equal(field(100).crop_info.fruit_grow_water_num, 0)
        f.call('FieldWater', { build_guid: 100 })
        assert.equal(root(100).ready, firstReady, 'watering does not change a frozen maturity time')
        assert.equal(field(100).crop_info.fruit_grow_water_num, 60)
        assert.throws(() => f.call('FieldHarvest', { build_guid: 100 }), /not ready/)
        edit((s) => {
            // Trusted already-earned pity boundary, not a replay of hundreds
            // of harvests. Both due trees share this one seed counter.
            s.home.dnaTrees.counters[83] = { version: 1, gold: 10000, purple: 19 }
        })
        now = root(104).ready
        const before = state(),
            disk = sql(),
            projected = structuredClone(before)
        refreshDnaTrees(f.tables, projected, now)
        const expected = structuredClone(projected.home.dnaTrees.roots[100].generated),
            encode = f.protocol.encode,
            homeSchema = f.protocol.byName.get('CSProtoHomeSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === homeSchema) throw Error('dna-maturity-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.game.tickRaw(f.session.id, f.session), /dna-maturity-codec/)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const mature = f.game.tickRaw(f.session.id, f.session)
        assert(mature.some((p) => p.id === f.protocol.byName.get('CSProtoHomeSync').id))
        assert.deepEqual(root(100).generated, expected)
        assert.equal(root(100).generated.rarity, 5)
        assert.equal(root(104).generated.before.gold, 50, 'the second root cannot reuse the first root hard pity')
        const legacySeal = structuredClone(state()),
            rawSeal = structuredClone(field(100).crop_info.dna_fruit_drop_result),
            qualityBeforeAdoption = structuredClone(legacySeal.home.dnaTrees.counters)
        delete legacySeal.home.dnaTrees.roots[100]
        prepareDnaTrees(f.tables, legacySeal, now)
        assert.equal(legacySeal.home.dnaTrees.roots[100].generated.basis, 'legacy-verified-result')
        assert.deepEqual(legacySeal.home.dnaTrees.roots[100].generated.rewards, rawSeal.reward.rewards)
        assert.equal(legacySeal.home.dnaTrees.roots[100].ready, firstReady)
        assert.deepEqual(
            legacySeal.home.dnaTrees.counters,
            qualityBeforeAdoption,
            'old sealed results do not fabricate pity history',
        )
        const invalidSeal = structuredClone(legacySeal)
        delete invalidSeal.home.dnaTrees.roots[100]
        invalidSeal.home.builds.find((b) => b.guid === 100).crop_info.dna_fruit_drop_result = null
        prepareDnaTrees(f.tables, invalidSeal, now)
        assert.equal(invalidSeal.home.dnaTrees.roots[100], undefined)
        assert.equal(
            invalidSeal.home.builds.find((b) => b.guid === 100).crop_info.dna_fruit_drop_result,
            null,
            'invalid old data is preserved for review',
        )
        const invalidRoot = structuredClone(legacySeal)
        invalidRoot.home.dnaTrees.roots[100] = null
        prepareDnaTrees(f.tables, invalidRoot, now)
        assert.equal(invalidRoot.home.dnaTrees.roots[100], null, 'damaged private data is not recreated')
        const quality = structuredClone(state().home.dnaTrees.counters[83]),
            revision = state().home.dnaTrees.revision
        f.game.tickRaw(f.session.id, f.session)
        assert.equal(state().home.dnaTrees.revision, revision)
        const sealed = structuredClone(root(100).generated),
            item = sealed.rewards[0].itemid,
            beforeStock = stock(item),
            beforeClaim = state(),
            diskBeforeClaim = sql(),
            harvestSchema = f.protocol.byName.get('CSProtoFieldHarvest').rsp
        assert.equal(f.tables.find('common_item', item).type, 322)
        assert.equal(
            sql().persisted.home.dnaTrees.roots[100].generated.rewards[0].itemid,
            item,
            'maturity is durably sealed before collection',
        )
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === harvestSchema) throw Error('dna-harvest-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('FieldHarvest', { build_guid: 100 }), /dna-harvest-codec/)
            assert.deepEqual(state(), beforeClaim)
            assert.deepEqual(sql(), diskBeforeClaim)
        } finally {
            f.protocol.encode = encode
        }
        const got = f.call('FieldHarvest', { build_guid: 100 }),
            result = f.protocol.decode(
                harvestSchema,
                got.find((p) => p.id === f.protocol.byName.get('CSProtoFieldHarvest').id).payload,
            )
        assert.equal(result.reward.rewards[0].itemid, item)
        assert.deepEqual(result.drop_ids, sealed.drop_ids)
        assert.equal(stock(item), beforeStock + 1)
        assert.equal(field(100).crop_info.seed_id, 83)
        assert.equal(field(100).crop_info.state, 3)
        assert.equal(root(100).ready - now, 24 * 3600)
        assert.equal(root(100).generated, undefined)
        assert.deepEqual(
            state().home.dnaTrees.counters[83],
            quality,
            'collecting an already generated fruit does not consume pity again',
        )
        assert.throws(() => f.call('FieldHarvest', { build_guid: 100 }), /not ready/)
        f.call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1003, pet_guid: worker })
        const workerPlan = structuredClone(root(104).generated),
            workerItem = workerPlan.rewards[0].itemid,
            workerStock = stock(workerItem)
        f.call('FieldHarvestList', { build_guids: [104], is_pet: true })
        assert.equal(stock(workerItem), workerStock)
        assert(
            state()
                .home.builds.find((b) => b.guid === 20)
                .auto_info.crops.some((r) => r.itemid === workerItem && r.itemnum >= 1),
        )
        f.call('GetAutoWorkCropReward', { u32: 20 })
        assert.equal(stock(workerItem), workerStock + 1)
        const persisted = structuredClone(state().home.dnaTrees),
            futureReady = root(100).ready
        f.store.close()
        f = petModelFixture(name, file)
        f.game.clock = () => now
        f.call('EnterHome', { creator_id: f.session.id })
        assert.deepEqual(state().home.dnaTrees, persisted)
        now = futureReady
        f.game.tickRaw(f.session.id, f.session)
        const repeat = structuredClone(root(100).generated),
            afterGeneration = structuredClone(state().home.dnaTrees.counters[83]),
            refund = stock(310970)
        f.call('FieldUnplant', { u32: 100 })
        assert.equal(stock(310970), refund + 1)
        assert.equal(state().home.dnaTrees.roots[100], undefined)
        assert.deepEqual(
            state().home.dnaTrees.counters[83],
            afterGeneration,
            'removal does not refund generated quality credit',
        )
        assert(repeat.rewards.length === 1)
        f.call('FieldPlant', { plant_info: [plant.plant_info[0]] })
        assert.equal(root(100).cycle, 0)
        const legacy = structuredClone(field(100).crop_info)
        edit((s) => {
            delete s.home.dnaTrees.roots[100]
            s.home.builds.find((b) => b.guid === 100).crop_info.state = 2
            s.home.builds.find((b) => b.guid === 100).crop_info.state_finish_time = 1
        })
        f.call('EnterGame', { open_id: name }, {})
        f.call('EnterHome', { creator_id: f.session.id })
        assert.equal(field(100).crop_info.state, 1)
        assert.equal(state().home.dnaTreeLegacyArchive[100].crop_info.state_finish_time, 1)
        assert.equal(root(100).generated, undefined, 'old unsealed offline clocks do not invent a fruit')
        assert.equal(field(100).crop_info.seed_id, legacy.seed_id)
        const away = structuredClone(state())
        away.world.map_id = 100
        Object.defineProperty(away.home, 'builds', {
            get() {
                throw Error('off-home tree scan')
            },
        })
        assert.equal(dnaTreesDue(f.tables, away, now + 999999), false)
        f.game.rng = entropyRng
    } finally {
        f.store.close()
    }
})
