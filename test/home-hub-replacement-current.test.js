import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { initialPetLabor, createPets } from '../src/pets.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { ranchWorkerLimit } from '../src/ranch.js'
import { homeHubStationPets } from '../src/home-hub.js'
import { seedPlayer } from '../src/player.js'
import { ensureHome, ensureHomeFarmHouses } from '../src/home.js'
import { registerFarmWorkers, farmWorkSlots } from '../src/handlers/farm-workers.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { ErrorCode } from '../src/error-codes.js'

function species(tables, labor, sizes) {
    const row = tables
        .get('pet_home_talent')
        .find(
            (r) =>
                (!sizes || sizes.includes(r.sizeType)) &&
                petModelEligibility(tables, r.id).eligible &&
                initialPetLabor(tables, r.id).some((v) => v.labor_id === labor && v.labor_grade > 0),
        )
    assert(row, 'a current eligible species must provide the actual required labor')
    return row.id
}

test('full hub production replacement follows the confirmed target withdrawal with default false, rolls back and keeps removal semantics', () => {
    const f = petModelFixture('hub-full-production-replace'),
        station = f.tables.get('home_building_production').find((r) => r.groupId === 21),
        sizes = station.petSize.split('|').map(Number),
        labor = Number(station.laborType.split('|')[0]),
        config = species(f.tables, labor, sizes),
        body = (id) => ({ pet_guid: id, build_guid: 18, build_type: 1, out_hub: false }),
        pet = (id) => f.state().pets.find((p) => p.guid === id),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let oldId, nextId, idleIds
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 30
            const limit = ranchWorkerLimit(f.tables, s, 'worker_max')
            assert(limit > 0)
            const grants = grantRewards(f.tables, s, [{ itemtype: 5, itemid: config, itemnum: limit + 1 }]).filter(
                (r) => r.itemtype === 5,
            )
            oldId = grants[0].guid
            nextId = grants.at(-1).guid
            idleIds = grants.slice(1, -1).map((r) => r.guid)
            // Trusted owned ready station and its current worker, not a replay
            // of late building construction. Labor comes from the real factory.
            s.home.builds.push({
                guid: 18,
                build_id: station.id,
                build_type: 8,
                status: 1,
                locate: { block_id: 101, anchor: 6750237, direction: 0 },
                station_pet_guid: oldId,
            })
            s.home.stationPets = [oldId, ...idleIds]
            for (const id of idleIds)
                Object.assign(
                    s.pets.find((p) => p.guid === id),
                    { work_status: 7, work_build: 0, capacity_id: 0 },
                )
            const old = s.pets.find((p) => p.guid === oldId)
            Object.assign(old, { work_status: 1, work_build: 18, capacity_id: station.petHomeAttribute })
        })
        const before = f.state(),
            sql = disk(),
            homeType = f.protocol.byName.get('CSProtoHomeSync').rsp
        f.protocol.encode = function (type, value, ...args) {
            if (type === homeType && value.home_hub?.station_pets?.map(String).includes(nextId))
                throw Error('hub-replace-codec')
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('PetStationed', body(nextId)), /hub-replace-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const packets = f.call('PetStationed', body(nextId)),
            reply = f.protocol.byName.get('CSProtoPetStationed').id,
            homeIndex = packets.findIndex((p) => p.id === 6102),
            replyIndex = packets.findIndex((p) => p.id === reply)
        assert(homeIndex >= 0 && replyIndex > homeIndex)
        const homeSync = f.protocol.decode(f.protocol.byId.get(6102).rsp, packets[homeIndex].payload)
        assert.deepEqual(homeSync.home_hub.station_pets, [...idleIds, nextId])
        assert.deepEqual(homeHubStationPets(f.state()), [...idleIds, nextId])
        assert.deepEqual([pet(oldId).work_status, pet(oldId).work_build, pet(oldId).capacity_id], [0, 0, 0])
        assert.equal(pet(nextId).work_build, 18)
        assert.equal(f.state().home.builds.find((b) => b.guid === 18).station_pet_guid, nextId)
        // Current sender uses the same GUID for an intentional removal click.
        f.call('PetStationed', body(nextId))
        assert.equal(pet(nextId).work_status, 7)
        assert.deepEqual(homeHubStationPets(f.state()), [...idleIds, nextId])
        const empty = f.state(),
            emptySql = disk()
        assert.throws(
            () => f.call('PetStationed', body(oldId)),
            (e) => e.code === ErrorCode.HomeHubFull,
        )
        assert.deepEqual(f.state(), empty)
        assert.deepEqual(disk(), emptySql)
        f.call('PetStationed', body(nextId))
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(pet(oldId).work_status, 0)
        assert.deepEqual(homeHubStationPets(f.state()), [...idleIds, nextId])

        // Farm caller component with real current farm species/definitions;
        // this is not a second Game or an actual farm-construction replay.
        const state = seedPlayer(f.tables, 77, 'farm-replacement-component'),
            home = ensureHome(f.tables, state),
            group = f.tables.get('home_building_group').find((r) => r.type === 16),
            building = f.tables.get('home_building').find((r) => r.groupId === group.groupId),
            capacity = f.tables.get('home_labor_capacity').find((r) => r.laborCapacityId === 1001),
            farmConfig = species(f.tables, capacity.laborType),
            farmLimit = ranchWorkerLimit(f.tables, state, 'worker_max'),
            workers = createPets(f.tables, state, farmConfig, farmLimit + 1),
            nextWorker = workers.at(-1)
        home.builds = [
            {
                guid: 19,
                build_id: building.id,
                build_type: 16,
                status: 1,
                locate: { block_id: 101, anchor: 6750237, direction: 0 },
            },
        ]
        state.world.map_id = Number(f.tables.get('game').find((r) => r.title === 'HOME_ID').value)
        ensureHomeFarmHouses(f.tables, state)
        home.stationPets = workers.slice(0, -1).map((p) => p.guid)
        for (const p of workers.slice(1, -1)) Object.assign(p, { work_status: 7, work_build: 0, capacity_id: 0 })
        home.builds[0].auto_info[farmWorkSlots.get(1001)] = workers[0].guid
        Object.assign(workers[0], { work_status: 5, work_build: 19, capacity_id: 1001 })
        const handlers = new Map()
        registerFarmWorkers((name, handler) => handlers.set(name, handler), f.tables)
        handlers.get('ChoseAutoWorkPet')(
            { tables: f.tables, state, now: 1800000000, pushBefore() {}, push() {} },
            { build_guid: 19, pet_guid: nextWorker.guid, work_type: 1001, out_hub: false },
        )
        assert.deepEqual(homeHubStationPets(state), [...workers.slice(1, -1).map((p) => p.guid), nextWorker.guid])
        assert.equal(workers[0].work_status, 0)
        assert.equal(home.builds[0].auto_info[farmWorkSlots.get(1001)], nextWorker.guid)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})

test('full hub ranch harvester replacement withdraws only its target and preserves the independent producer domain', () => {
    const f = petModelFixture('hub-full-ranch-replace'),
        labor = Number(f.tables.get('game').find((r) => r.title === 'HOME_PET_RANCH_HARVEST_LABORTYPE').value),
        config = species(f.tables, labor)
    let ids, producer, idleIds
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.world.map_id = Number(f.tables.get('game').find((r) => r.title === 'HOME_ID').value)
            s.player.basic_info.lv = 30
            const limit = ranchWorkerLimit(f.tables, s, 'worker_max')
            ids = grantRewards(f.tables, s, [{ itemtype: 5, itemid: config, itemnum: limit + 1 }])
                .filter((r) => r.itemtype === 5)
                .map((r) => r.guid)
            idleIds = ids.slice(1, -1)
            s.home.stationPets = [...idleIds]
            for (const id of idleIds)
                Object.assign(
                    s.pets.find((p) => p.guid === id),
                    { work_status: 7, work_build: 0, capacity_id: 0 },
                )
            producer = grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }]).find(
                (r) => r.itemtype === 5,
            ).guid
            new SystemUnlocks(f.tables).prepare(s)
        })
        const assign = (id, role = 2) =>
            f.call('RanchSetPetOption', {
                block_id: 201,
                pet_guid: id,
                work_type: role,
                slot: role === 1 ? 1 : 0,
                out_hub: false,
            })
        assign(producer, 1)
        assign(ids[0])
        assert.equal(homeHubStationPets(f.state()).length, ranchWorkerLimit(f.tables, f.state(), 'worker_max'))
        const production = structuredClone(f.state().home.ranches[201].product_pets)
        assign(ids.at(-1))
        assert.deepEqual(homeHubStationPets(f.state()), [...idleIds, ids.at(-1)])
        assert.equal(f.state().pets.find((p) => p.guid === ids[0]).work_status, 0)
        assert.equal(f.state().home.ranches[201].harvest_pet, ids.at(-1))
        assert.deepEqual(f.state().home.ranches[201].product_pets, production)
        assert.equal(f.state().pets.find((p) => p.guid === producer).work_status, 6)
    } finally {
        f.store.close()
    }
})
