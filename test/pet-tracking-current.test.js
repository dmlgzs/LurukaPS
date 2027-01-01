import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { PetTrackingCatalog, recordTrackingDeath, currentPetTrackingSources } from '../src/pet-tracking.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { refreshRandomHabitats } from '../src/world-random-habitats.js'

test('tracking isolates dangling customized enemies and skips dungeon deaths before indexing', () => {
    const rows = {
        world_city: [
            { id: 100, type: 1 },
            { id: 6200, type: 2 },
        ],
        pet: [
            { id: 500912, IsCatch: 1 },
            { id: 500297, IsCatch: 1 },
        ],
        enemy: [
            { id: 310951, petCategory: 30, petId: 500912 },
            { id: 310369, petCategory: 30, petId: 12 },
        ],
        enemy_pack: [
            { id: 310951, enemyId: 310951 },
            { id: 20002036, enemyId: 310951 },
            { id: 310369, enemyId: 310369 },
        ],
        pet_customized: [{ id: 12, petId: 500297 }],
    }
    let reads = 0
    const tables = {
        get: (name) => {
            reads++
            return rows[name]
        },
        find: (name, id) => rows[name].find((row) => row.id === id),
    }
    const state = { world: { map_id: 6200 } }
    const enemy = { uuid: String((3n << 56n) | 123n), pack_id: 310951, object_id: 123, slot: 0 }
    assert.equal(recordTrackingDeath(tables, state, enemy, 1800000000), false)
    assert.equal(reads, 0)
    state.world.map_id = 100
    assert.equal(recordTrackingDeath(tables, state, enemy, 1800000000), false)
    const { packs } = currentPetTrackingSources(tables)
    assert.equal(packs.get(310951).pet, 0)
    assert.equal(packs.get(20002036).pet, 0)
    assert.equal(packs.get(310369).pet, 500297)
    assert.equal(state.petTrackingDeaths, undefined)
})

test('18052 projects remote day and night choices without rerolling or overriding current scene locks', (t) => {
    const f = petModelFixture('remote-habitat-time')
    t.after(() => f.store.close())
    const { tables, protocol } = f,
        now = 1800000000
    const catalog = new PetTrackingCatalog(tables)
    const day = 6101263,
        night = 6100465
    const visible = (state, pet, id) =>
        catalog.targets(state, pet, now).some((row) => row.map_id === 100 && row.obj_id === id)
    f.store.transact(f.session.id, now, (s) => {
        qualifyCurrentCombatWorld(tables, s)
        s.world.weather = 1
        refreshRandomHabitats(
            { tables, state: s, now, randomInt: () => 0 },
            { initialize: true, sceneReset: true, publish: false },
        )
        assert(visible(s, 500366, day))
        assert(!visible(s, 500354, night))
        // A current scene can still hold the admitted daytime roster.
        s.world.weather = 16
        assert(visible(s, 500366, day))
        s.world.map_id = 101
        delete s.combat
        // Isolate these two real sites for the nearest-target response.
        for (const pet of [500366, 500354])
            for (const { map, row } of catalog.byPet.get(pet)) {
                if (map !== 100 || ![day, night].includes(row.id))
                    s.worldObjects[map + ':' + row.id] = { active: false }
            }
    })
    const before = structuredClone(f.state())
    const track = (pet_id) => {
        const packets = f.call('TrackPetReq', { pet_id, ts: 77 })
        return protocol.decode(protocol.byId.get(18053).rsp, packets.find((p) => p.id === 18053).payload)
    }
    assert(!track(500366).obj_id)
    const response = track(500354)
    assert.equal(response.map_id, 100)
    assert.equal(response.obj_id, night)
    assert.equal(response.ts, 77)
    assert.deepEqual(f.state(), before)
    const returned = structuredClone(before)
    returned.world.map_id = 100
    refreshRandomHabitats(
        { tables, state: returned, now, randomInt: () => 0 },
        { initialize: true, sceneReset: true, publish: false },
    )
    assert(!visible(returned, 500366, day))
    assert(visible(returned, 500354, night))
    before.taskRecords.push({ task_id: 400201, count: 1, time: now })
    assert(!visible(before, 500354, night), 'a different task pool needs a new draw before tracking')
})

test('current new-species tracking uses current habitats, echoes the token and preserves read-only query semantics', () => {
    const f = petModelFixture('current-pet-tracking'),
        petId = 500932,
        objectId = 4500084,
        world = new WorldObjectCatalog(f.tables),
        location = world.object(100, objectId),
        actor = String((3n << 56n) | BigInt(objectId)),
        call = (name, request) =>
            f.call(name, request).map((packet) => ({
                ...packet,
                data: f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
            }))
    try {
        assert.equal(f.tables.find('pet', petId).IsCatch, 1)
        assert.equal(location.row.expandId, 5186)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = { ...location.pos }
            s.worldObjects = {}
            delete s.combat
        })
        const before = structuredClone(f.state()),
            revision = f.store.playerById.get(f.session.id).revision,
            replies = call('TrackPetReq', { pet_id: petId, ts: 0xffffffff }),
            tracked = replies.find((p) => p.id === 18053).data
        assert.equal(replies[0].id, 18052)
        assert.equal(replies[0].payload.length, 0)
        assert.equal(tracked.ts, 0xffffffff)
        assert.equal(tracked.map_id, 100)
        assert.equal(tracked.obj_id, objectId)
        assert.deepEqual(tracked.pos, location.pos)
        assert.deepEqual(f.state(), before)
        assert.equal(f.store.playerById.get(f.session.id).revision, revision)
        const definition = enemyDefinition(f.tables, f.state(), actor)
        assert.equal(f.tables.find('enemy', definition.config_id).petId, petId)
        const preview = call('GetCatchPetInfo', { tar_id: [actor], day_weather: 2, reason: 1 }).find(
            (p) => p.id === 11031,
        ).data
        assert.equal(preview.pets.length, 1)

        const catalog = new PetTrackingCatalog(f.tables)
        const remote = {
            ...f.state(),
            world: { ...f.state().world, map_id: 101 },
            petCaptureResults: { [actor]: { map_id: 100, guid: 'previous-capture', time: 1799999999 } },
        }
        assert(
            !catalog
                .targets(remote, petId, 1800000000)
                .some((target) => target.map_id === 100 && target.obj_id === objectId && target.slot === 0),
            'cross-map searches retain the captured slot receipt',
        )
        assert.equal(
            catalog.source.packs.get(310369).pet,
            500297,
            'customized enemies index under their current base species',
        )
        assert(!catalog.maps.has(904), 'a worldmap absent from the complete current export is not fabricated')
        f.store.transact(f.session.id, 0, (s) => {
            assert.equal(
                recordTrackingDeath(
                    f.tables,
                    s,
                    { uuid: actor, pack_id: definition.pack_id, object_id: objectId, slot: 0 },
                    1800000000,
                ),
                true,
            )
            for (const candidate of catalog.byPet.get(petId))
                if (candidate.map !== 100 || candidate.row.id !== objectId)
                    s.worldObjects[candidate.map + ':' + candidate.row.id] = { active: false }
            // This source group has three slots. The supplied live snapshot
            // admits only slot zero; no static fallback may refill the others.
            s.worldObjects['100:' + objectId] = {
                expand_data: {
                    battle_group: {
                        world_indexes: [0],
                        monsters: [
                            {
                                uid: actor,
                                enemy_pack: definition.pack_id,
                                obj_key: { obj_index: 0 },
                                hp: 0,
                                alive_state: 1,
                            },
                        ],
                    },
                },
            }
        })
        const blocked = call('TrackPetReq', { pet_id: petId, ts: 8 }).find((p) => p.id === 18053).data
        assert.equal(blocked.ts, 8)
        assert.equal(blocked.map_id ?? 0, 0)
        assert.throws(
            () => f.call('TrackPetReq', { pet_id: 500189, ts: 9 }),
            (e) => e.code === ErrorCode.PetConfNotExist,
        )

        const damaged = Object.create(f.tables)
        damaged.get = (name) => {
            if (name === 'worldmap_100')
                throw Object.assign(new Error('Declared current map file missing'), { code: 'ENOENT' })
            return f.tables.get(name)
        }
        assert.throws(() => new PetTrackingCatalog(damaged), /Declared current map file missing/)
    } finally {
        f.store.close()
    }
})
