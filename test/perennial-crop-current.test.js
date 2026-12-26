import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ensureHomeFarmHouses } from '../src/home.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { cropGrowth } from '../src/crop-rewards.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { perennialDefinition, planPerennialHarvest } from '../src/perennial-crops.js'
import { ErrorCode } from '../src/error-codes.js'
import { committedPlayer } from './helpers/committed-player.js'

test('ordinary58 seals first/repeat rounds, retains its root and1048 timing, shares manual/worker payouts, and never catches up legacy clocks', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = 1800000000,
        sequence = 1,
        session = {},
        draws = 0
    const high = (min, max) => {
        draws++
        return max === undefined ? min - 1 : max - 1
    }
    const game = new Game(protocol, store, tables, { clock: () => now, rng: high })
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state
    const field = () => state().home.builds.find((b) => b.guid === 100)
    const house = () => state().home.builds.find((b) => b.guid === 20)
    const plan = () => state().home.cropOutcomes?.[100]
    const crop = () => field().crop_info
    const count = (id) =>
        state()
            .player.sbag_infos.items.filter((i) => i.itemid === id)
            .reduce((n, i) => n + i.itemnum, 0)
    const refresh = () => {
        session = {}
        call('EnterGame', { open_id: 'perennial-basic' })
        call('EnterHome', { creator_id: session.id })
    }
    const fail = (name, request) => {
        const before = structuredClone(state()),
            encode = protocol.encode,
            sql = store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
        protocol.encode = function (type, value) {
            if (type === protocol.byName.get('CSProto' + name).rsp) throw Error('perennial-first-packet')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => call(name, request), /perennial-first-packet/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id), sql)
    }
    const totals = () =>
        Object.entries(state().home.farmHarvestProgress?.counts ?? {}).reduce(
            (v, [key, n]) => {
                v[key.startsWith('manual:') ? 'manual' : 'worker'] += n
                return v
            },
            { manual: 0, worker: 0 },
        )
    try {
        call('EnterGame', { open_id: 'perennial-basic' })
        const seed = tables.find('home_seeds', 58),
            seedItem = tables.get('common_item').find((r) => r.type === 310 && r.subId === seed.id)
        const repeat88 = planPerennialHarvest(tables, tables.find('home_seeds', 88), (max) => max - 1)
        assert.equal(
            repeat88.rewards.reduce((n, r) => n + r.itemnum, 0),
            11,
            'actual88 dropType2 keeps all three configured normal rows',
        )
        const drops = perennialDefinition(tables, seed).drops
        const unknown = {
            find: (name, id) =>
                name === 'home_drop' && id === drops[0].id ? { ...drops[0], itemType: 9 } : tables.find(name, id),
        }
        assert.throws(
            () => perennialDefinition(unknown, seed),
            { code: ErrorCode.FunctionClosed },
            'unknown positive row is rejected rather than removed/reweighted',
        )
        const dna = tables.get('home_seeds').find((r) => r.harvestType === 3)
        assert.throws(() => perennialDefinition(tables, dna), { code: ErrorCode.FunctionClosed })
        let workerGuid
        store.transact(session.id, 0, (s) => {
            s.player.basic_info.lv = 40
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            const type = tables.find('home_fieldtype', 3),
                building = tables.find('home_building', type.homeBuildingId),
                group = tables.get('home_building_group').find((r) => r.groupId === building.groupId)
            s.home.builds.push({
                guid: 100,
                build_id: building.id,
                build_type: group.type,
                status: 1,
                locate: { block_id: 102, anchor: gridAnchor(-50, 10), direction: 0 },
                crop_info: { field_type: 3, water_num: type.waterMax, water_max: type.waterMax },
            })
            const hut = tables
                .get('home_building')
                .find((r) => tables.get('home_building_group').some((g) => g.groupId === r.groupId && g.type === 16))
            s.home.builds.push({
                guid: 20,
                build_id: hut.id,
                build_type: 16,
                status: 1,
                locate: { block_id: 101, anchor: gridAnchor(-50, -10), direction: 0 },
            })
            ensureHomeFarmHouses(tables, s)
            s.home.technology ??= { levels: {}, spent: 0 }
            const tech = tables.find('home_technology', 2008101)
            s.home.technology.levels[tech.type] = { level: tech.level, lastTime: 0, isOpened: true }
            const labor = tables.get('home_labor_capacity').find((r) => r.laborCapacityId === 1003).laborType
            const profile = tables
                .get('pet_home_talent')
                .find(
                    (r) =>
                        String(r.laborType).split('|').map(Number).includes(labor) &&
                        tables.find('pet', r.id) &&
                        petModelEligibility(tables, r.id).eligible,
                )
            grantRewards(tables, s, [
                { itemtype: 3, itemid: seedItem.id, itemnum: 3 },
                { itemtype: 5, itemid: profile.id, itemnum: 1 },
            ])
            workerGuid = s.pets.find((r) => r.config_id === profile.id).guid
        })
        call('EnterHome', { creator_id: session.id })
        const seedsBefore = count(seedItem.id)
        call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: seedItem.id }] })
        assert.equal(count(seedItem.id), seedsBefore - 1)
        assert.equal(crop().state, 1)
        assert.equal(state().home.perennialCrops[100].cycle, 0)
        assert.equal(plan(), undefined)
        assert.throws(() => call('FieldHarvest', { build_guid: 100 }), { code: ErrorCode.HomeFieldHarvestTimeLimit })
        const waiting = structuredClone(crop()),
            d0 = draws
        refresh()
        assert.deepEqual(crop(), waiting)
        assert.equal(
            state().home.perennialLegacyArchive?.[100],
            undefined,
            'new waiting marker is not migrated as legacy',
        )
        assert.equal(draws, d0)
        fail('FieldWater', { build_guid: 100 })
        call('FieldWater', { build_guid: 100 })
        call('WaterFinish', { build_guid: 100 })
        const first = structuredClone(plan()),
            firstClock = cropGrowth(seed, tables, state(), field())
        assert.equal(first.ready, now + firstClock.grow + firstClock.pre)
        assert(
            firstClock.pre < perennialDefinition(tables, seed).times.pre,
            'generic current1048 reduction also applies to ordinary trees',
        )
        assert.equal(crop().state, 2)
        const beforeMove = draws
        call('FieldReplant', { main_build: { guid: 100, locate: { ...field().locate, anchor: gridAnchor(-50, 12) } } })
        assert.deepEqual(plan(), first)
        assert.equal(draws, beforeMove)
        refresh()
        assert.deepEqual(plan(), first)
        assert.equal(draws, beforeMove)
        now = first.ready - 1
        assert.throws(() => call('FieldHarvest', { build_guid: 100 }), /not ready/)
        now = first.ready
        fail('FieldHarvest', { build_guid: 100 })
        assert.deepEqual(plan(), first)
        const beforeItems = new Map(first.rewards.map((r) => [r.itemid, count(r.itemid)]))
        call('FieldHarvest', { build_guid: 100 })
        for (const r of first.rewards) assert.equal(count(r.itemid), beforeItems.get(r.itemid) + r.itemnum)
        assert.equal(crop().seed_id, seed.id)
        assert.equal(crop().state, 3)
        assert.equal(field().guid, 100)
        assert.equal(state().home.perennialCrops[100].cycle, 2)
        assert.throws(() => call('FieldClose', { field_id: 100 }), /Planted farmland/)
        assert.throws(() => call('FieldHarvest', { build_guid: 100 }), /not ready/)
        const second = structuredClone(plan()),
            collected = first.rewards.reduce((n, r) => n + r.itemnum, 0)
        assert.equal(second.ready, now + firstClock.pre)
        assert.deepEqual(totals(), { manual: collected, worker: 0 })
        assert.throws(() => call('FieldWater', { build_guid: 100 }), /does not need watering/)
        const interval = perennialDefinition(tables, seed).water[0]
        now += interval + 1
        const beforeWater = draws
        call('FieldWater', { build_guid: 100 })
        call('WaterFinish', { build_guid: 100 })
        assert.deepEqual(plan(), second)
        assert.equal(crop().fruit_grow_water_num, perennialDefinition(tables, seed).water[1])
        assert.equal(draws, beforeWater)
        now = second.ready
        assert.throws(() => call('FieldHarvestList', { build_guids: [100], is_pet: true }), /No assigned farm worker/)
        call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1003, pet_guid: workerGuid })
        const bagBeforeWorker = new Map(second.rewards.map((r) => [r.itemid, count(r.itemid)]))
        call('FieldHarvestList', { build_guids: [100], is_pet: true })
        for (const r of second.rewards) assert.equal(count(r.itemid), bagBeforeWorker.get(r.itemid))
        assert.equal(
            house().auto_info.crops.reduce((n, r) => n + r.itemnum, 0),
            second.rewards.reduce((n, r) => n + r.itemnum, 0),
        )
        assert.equal(totals().worker, 0, 'storage credit waits for actual claim')
        call('GetAutoWorkCropReward', { u32: 20 })
        assert.equal(
            totals().worker,
            second.rewards.reduce((n, r) => n + r.itemnum, 0),
        )
        call('QuickOperateSeedStore', { build_guid: 20, items: [{ itemtype: 3, itemid: seedItem.id, itemnum: 1 }] })
        const beforeCancel = draws,
            refundBefore = count(seedItem.id)
        call('FieldUnplant', { u32: 100 })
        assert.equal(draws, beforeCancel, 'cancellation does not seal or draw another round')
        assert.equal(count(seedItem.id), refundBefore + 1)
        assert.equal(plan(), undefined)
        assert.equal(state().home.perennialCrops[100], undefined)
        call('ChoseAutoWorkPet', { build_guid: 20, work_type: 1001, pet_guid: workerGuid })
        call('FieldPlant', { is_pet: true, plant_info: [{ build_guid: 100, seed_id: seedItem.id }] })
        assert.equal(crop().state, 1)
        assert.equal(
            house().auto_info.seeds.some((r) => r.itemid === seedItem.id),
            false,
        )
        assert.equal(draws, beforeCancel, 'new waiting planting does not seal before first watering')
        // The test crossed a daily boundary. Resolve portal selection for
        // this day before measuring the RNG used by crop recovery alone.
        refresh()
        assert.equal(crop().state, 1)
        assert.equal(plan(), undefined)
        // An imported old clock/old-format result is archived verbatim, never paid.
        const legacyCrop = {
                ...structuredClone(crop()),
                state: 2,
                state_start_time: now - 1000000,
                state_finish_time: now - 500000,
                grow_cost_time: 500000,
                pre_cost_time: 1000,
            },
            legacyPlan = {
                version: 1,
                seed_id: seed.id,
                started: legacyCrop.state_start_time,
                rewards: first.rewards,
                drop_ids: first.drop_ids,
            }
        store.transact(session.id, 0, (s) => {
            s.home.builds.find((b) => b.guid === 100).crop_info = legacyCrop
            delete s.home.perennialCrops[100]
            s.home.cropOutcomes[100] = legacyPlan
        })
        const bagLegacy = structuredClone(state().player.sbag_infos),
            legacyDraws = draws
        refresh()
        assert.equal(crop().state, 1)
        assert.equal(crop().state_finish_time, 0)
        assert.equal(plan(), undefined)
        assert.deepEqual(state().home.perennialLegacyArchive[100].crop_info, legacyCrop)
        assert.deepEqual(state().home.perennialLegacyArchive[100].outcome, legacyPlan)
        assert.deepEqual(state().player.sbag_infos, bagLegacy)
        assert.equal(draws, legacyDraws)
        store.flushPending()
        const saved = committedPlayer(store, session.id).persisted
        assert.equal(saved.home.perennialCrops[100].cycle, 0)
    } finally {
        store.close()
    }
})
