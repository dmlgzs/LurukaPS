import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { allocateHomeGuid } from '../src/home-identities.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { ranchBonusFixture } from './ranch-bonus-fixture.js'

test('6156 precise farm assignment, retry, cancellation and hub withdrawal follow the station UI', (t) => {
    const f = petModelFixture('farm-precision-current')
    t.after(() => f.store.close())
    const pet = f.owned(500002)
    const building = f.store.transact(f.session.id, 0, (s) => {
        s.home.level = 30
        const guid = allocateHomeGuid(s.home)
        s.home.builds.push({
            guid,
            build_id: 20171,
            build_type: 16,
            status: 1,
            locate: { block_id: 101, anchor: 6750200, direction: 0 },
        })
        return guid
    })
    const role = () => f.state().home.builds.find((b) => b.guid === building).auto_info.water_pet
    const send = (seq, options) =>
        f.game.dispatch(f.session, {
            id: 6156,
            seq,
            payload: f.protocol.encode(f.protocol.byId.get(6156).req, {
                pet_guid: pet.guid,
                build_guid: building,
                work_type: 1002,
                ...options,
            }),
        })
    const locked = (frames) =>
        frames
            .filter((p) => p.id === 6517)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(6517).rsp, p.payload).pet_infos?.pets ?? [])
            .find((p) => p.guid === pet.guid)?.station_lock
    const set = { out_hub: false }
    assert.equal(locked(send(101, set)), true)
    const goal = f.tables.get('achievement').find((row) => row.finishCondition === '15025#1').id
    assert(f.state().achievements.entries[goal].finishTime > 0)
    send(101, set)
    send(102, {})
    assert.equal(role(), pet.guid)
    assert.equal(locked(send(103, set)), false)
    assert.equal(role(), '0')
    assert(f.state().home.stationPets.includes(pet.guid))
    send(103, set)
    assert.equal(role(), '0')
    assert.equal(locked(send(104, set)), true)
    send(103, set)
    assert.equal(role(), pet.guid)
    assert.equal(locked(send(105, { out_hub: true })), false)
    assert(!f.state().home.stationPets.includes(pet.guid))
    assert(f.state().achievements.entries[goal].finishTime > 0)
})

test('6532 retries preserve the pinned worker and a prior cancellation cannot clear a later assignment', (t) => {
    const f = petModelFixture('home-production-retry')
    t.after(() => f.store.close())
    const id = f.owned(500002).guid
    f.owned(500001)
    const building = f.store.transact(f.session.id, 0, (s) => {
        s.home.level = 30
        const guid = allocateHomeGuid(s.home)
        s.home.builds.push({
            guid,
            build_id: 130041,
            build_type: 24,
            status: 1,
            locate: { block_id: 101, anchor: 6750200, direction: 0 },
        })
        return guid
    })
    const send = (seq, out_hub = false) =>
        f.game.dispatch(f.session, {
            id: 6532,
            seq,
            payload: f.protocol.encode(f.protocol.byId.get(6532).req, {
                pet_guid: id,
                build_type: 1,
                build_guid: building,
                source_build: 0,
                out_hub,
            }),
        })
    const assigned = () => f.state().home.builds.find((b) => b.guid === building).station_pet_guid
    const first = send(101)
    const profiles = first
        .filter((p) => p.id === 6517)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(6517).rsp, p.payload).pet_infos.pets)
    assert.deepEqual(
        profiles.map((p) => p.guid),
        [id],
    )
    assert.equal(profiles[0].station_lock, true)
    assert(!first.some((p) => [10006, 10009, 6547].includes(p.id)))
    assert.equal(assigned(), id)
    const before = structuredClone(f.state())
    send(101)
    assert.equal(assigned(), id)
    assert.deepEqual(f.state(), before)
    send(102, true)
    assert.equal(assigned(), '0')
    assert(!f.state().home.stationPets.includes(id))
    send(102, true)
    assert.equal(assigned(), '0')
    // Reassigning a carried pet must still remove its combat bonuses.
    const manager = f.state().player.group_mgrs.find((m) => m.type === 1)
    const owner = manager.groups.find((g) => g.id === manager.cur_group).control
    f.call('WearPet', { hero_guid: owner, pet_guid: id })
    const displaced = send(103)
    const actors = displaced
        .filter((p) => p.id === 10006)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10006).rsp, p.payload).heros)
    assert(actors.some((actor) => actor.hero_guid === owner))
    assert(actors.some((actor) => actor.hero_guid === id))
    assert.equal(f.state().pets.find((p) => p.guid === id).hero_id, '0')
    send(102, true)
    assert.equal(assigned(), id)
    assert(f.state().home.stationPets.includes(id))
})

test('current fixed collection workers publish station lock atomically and clear it on cancel or formation transfer', () => {
    const f = petModelFixture('home-precise-station-current'),
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        station = f.tables.get('home_building_homecollection')[0],
        wire = (packets, guid) =>
            packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).pet_infos?.pets ?? [])
                .findLast((p) => p.guid === guid)
    let id, build
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.home.level = 30
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }])
            const pet = s.pets.find((p) => p.config_id === 500001)
            id = pet.guid
            pet.labor_infos = String(station.laborType)
                .split('|')
                .map((labor_id) => ({ labor_id: Number(labor_id), labor_grade: 1 }))
            pet.satiety_val = 10000
            pet.talent_id = []
            build = allocateHomeGuid(s.home)
            // Qualified owned-building checkpoint, not placement/tutorial replay.
            s.home.builds.push({
                guid: build,
                build_id: station.id,
                build_type: 24,
                status: 1,
                locate: { block_id: 101, anchor: 6750200, direction: 0 },
            })
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const request = { pet_guid: id, build_type: 1, build_guid: build },
            before = structuredClone(state()),
            disk = sql(),
            type = f.protocol.byName.get('CSProtoPetInfoSync').rsp
        let intercepted = false
        f.protocol.encode = function (name, value, ...rest) {
            if (name === type && value.pet_infos?.pets.some((p) => p.guid === id && p.station_lock === true)) {
                intercepted = true
                throw Error('precise-station-codec')
            }
            return encode.call(this, name, value, ...rest)
        }
        assert.throws(() => f.call('PetStationed', request), /precise-station-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.equal(wire(f.call('PetStationed', request), id).station_lock, true)
        const saved = structuredClone(state()),
            projected = petSyncPresentation(f.tables, state(), { pet_infos: { pets: state().pets } })
        assert.equal(projected.pet_infos.pets.find((p) => p.guid === id).station_lock, true)
        assert.deepEqual(state(), saved, 'snapshot projection does not write assets, work or clocks')
        assert.equal(wire(f.call('EnterGame', { open_id: f.name }, {}), id).station_lock, true)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === id).station_lock = true
        })
        assert.equal(wire(f.call('PetStationed', request), id).station_lock, false)
        assert.equal(state().pets.find((p) => p.guid === id).station_lock, false)
        assert.equal(state().home.builds.find((b) => b.guid === build).station_pet_guid, '0')
        assert.equal(wire(f.call('PetStationed', request), id).station_lock, true)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === id).station_lock = true
        })
        const manager = state().player.group_mgrs.find((m) => m.type === 1),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control
        assert.equal(wire(f.call('WearPet', { hero_guid: hero, pet_guid: id }), id).station_lock, false)
        assert.equal(state().pets.find((p) => p.guid === id).station_lock, false)
        assert.equal(state().home.builds.find((b) => b.guid === build).station_pet_guid, '0')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})

test('current ranch harvesting precision can be cancelled with its selected GUID while exact request retries stay inert', () => {
    const f = ranchBonusFixture('ranch-precise-station-current'),
        lock = (packets, guid) =>
            packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).pet_infos?.pets ?? [])
                .findLast((p) => p.guid === guid)?.station_lock
    try {
        const id = f.pets[2]
        assert.equal(lock(f.harvestWorker(), id), true)
        const entry = f.protocol.byName.get('CSProtoRanchSetPetOption'),
            request = {
                id: entry.id,
                seq: 1000001,
                payload: f.protocol.encode(entry.req, { block_id: 201, slot: 0, pet_guid: id, work_type: 2 }),
            },
            stock = structuredClone(f.state().home.ranches[201].drops)
        assert.equal(lock(f.game.dispatch(f.session, request), id), false)
        assert.equal(f.state().home.ranches[201].harvest_pet, '0')
        assert.deepEqual(f.state().home.ranches[201].drops, stock)
        f.game.dispatch(f.session, request)
        assert.equal(f.state().home.ranches[201].harvest_pet, '0')
        assert.equal(lock(f.harvestWorker(), id), true)
        f.game.dispatch(f.session, request)
        assert.equal(
            f.state().home.ranches[201].harvest_pet,
            id,
            'late replay of the old cancel cannot remove the new assignment',
        )
        assert.equal(lock(f.relogin(), id), true)
    } finally {
        f.close()
    }
})
