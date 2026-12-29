import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPetFromSpecimen, petData } from '../src/pets.js'
import { combatState } from '../src/combat-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { taskResourcePlan } from '../src/task-resource-consumption.js'
import { petRemovalBindings } from '../src/pet-removal-bindings.js'

test('live home slots include the actual active PetEatInfo and omit finished meals and display pedestals', () => {
    const state = {
        player: { heros_info: { heros: [] } },
        home: {
            builds: [
                {
                    pet_canteen: {
                        pets: [
                            { pet_guid: '91', finish_time: 101 },
                            { pet_guid: '92', finish_time: 100 },
                        ],
                    },
                },
                { collect_build_data: { pet_guid: '93' } },
                { pet_show_info: { pet_guid: '94' } },
            ],
        },
    }
    assert.deepEqual([...petRemovalBindings(state, 100).stationed], ['91', '93'])
})
import { heroBattleLimits, petModules } from '../src/battle.js'

test('6512 checks hub ownership before refunding a batch and permits release after 6552 withdrawal', (t) => {
    const f = petModelFixture('release-hub-backref')
    t.after(() => f.store.close())
    const ids = [f.owned(500001).guid, f.owned(500002).guid]
    f.store.transact(f.session.id, 0, (s) => {
        for (const p of s.pets) p.is_lock = false
        // A stale local profile still has a live hub slot.
        s.home.stationPets = [ids[1]]
    })
    const before = structuredClone(f.state())
    const release = () => f.call('DelPet', { pet_list: ids })
    assert.throws(release, { code: ErrorCode.PetIsWorking })
    assert.deepEqual(f.state(), before)
    const item = { item_type: 5, item_id: 500002, item_guid: ids[1], item_count: 1 }
    assert.throws(() => taskResourcePlan({ tables: f.tables, state: f.state() }, [item]), { code: ErrorCode.PetInWork })
    f.call('PetStationInHomeHub', { pet_guid: ids[1], type: 1 })
    assert.ok(!f.state().home.stationPets.includes(ids[1]))
    release()
    assert.equal(f.state().pets.length, 0)
    assert.equal(f.state().releaseLedgers.pet.count, 2)
})

test('6512 retires only the released pet from recovery and battle energy', (t) => {
    const f = petModelFixture('release-pet-vitals')
    t.after(() => f.store.close())
    const pet = f.owned(500023),
        other = f.owned(500001)
    f.call('PetLock', { guid: pet.guid, lock_operate: true })
    f.store.transact(f.session.id, 0, (state) => {
        const battle = combatState(state, 1800000000)
        battle.heroCooldowns = { version: 1, actors: {}, pending_charges: {} }
        for (const profile of [pet, other]) {
            const { guid, config_id } = profile
            const max_hp = heroBattleLimits(petModules(f.tables, state, profile, [])).hp
            battle.heroCooldowns.actors[guid] = {}
            battle.heroCooldowns.pending_charges[guid] = true
            ;(battle.friendlyPets ??= {})[guid] = {
                version: 1,
                uuid: guid,
                config_id,
                hp: Math.floor(max_hp / 4),
                max_hp,
                alive_state: 1,
                duration: 20,
                remaining: 15,
                clock: { at: 1800000000, session: '0'.repeat(64), ready: true, running: false },
            }
            battle.entities[guid] = { uuid: guid, sp: 12 }
            ;(battle.petSp ??= {})[guid] = 17
            ;(battle.energyRemainders ??= {})[guid] = 50
            ;(battle.energyNaturalRemainders ??= {})[guid] = 30
        }
    })
    const release = () => f.call('DelPet', { pet_list: [pet.guid] })
    assert.throws(release, /locked/)
    assert.equal(f.state().combat.friendlyPets[pet.guid].remaining, 15)
    f.call('PetLock', { guid: pet.guid, lock_operate: false })
    const before = f.state().combat
    release()
    const after = f.state().combat
    assert(!f.state().pets.some((row) => row.guid === pet.guid))
    for (const key of ['actors', 'pending_charges']) {
        assert.equal(after.heroCooldowns[key][pet.guid], undefined)
        assert.deepEqual(after.heroCooldowns[key][other.guid], before.heroCooldowns[key][other.guid])
    }
    for (const field of ['friendlyPets', 'entities', 'petSp', 'energyRemainders', 'energyNaturalRemainders']) {
        assert.equal(after[field]?.[pet.guid], undefined, field)
        assert.deepEqual(after[field][other.guid], before[field][other.guid], field)
    }
})

function assertIdle(pet) {
    for (const [field, value] of Object.entries({
        work_status: 0,
        work_build: 0,
        capacity_id: 0,
        station_lock: false,
    })) {
        assert(Object.hasOwn(pet, field), `missing ${field}`)
        assert.equal(pet[field], value)
    }
}

for (const legacy of [false, true]) {
    test(`${legacy ? 'legacy' : 'fresh'} capture syncs explicit idle state and releases without a hub visit`, (t) => {
        const f = petModelFixture(`release-home-${legacy}`)
        t.after(() => f.store.close())
        let guid
        f.store.transact(f.session.id, 0, (state) => {
            const profile = petData(f.tables, 500023, '0', 0)
            // Ordinary 500023 is below PET_LOCK_RARE. Use the protected
            // appearance so both fresh and legacy releases exercise PetLock.
            profile.special = 4
            const pet = createPetFromSpecimen(f.tables, state, profile)
            guid = pet.guid
            assert.equal(pet.is_lock, profile.is_lock)
            if (legacy) {
                for (const field of ['work_status', 'work_build', 'capacity_id', 'station_lock']) delete pet[field]
            } else assertIdle(pet)
        })
        const packets = f.call('EnterGame', { open_id: f.name, reconnect: true }, {})
        const sync = f.protocol.byName.get('CSProtoPetInfoSync')
        const wire = packets
            .filter((packet) => packet.id === sync.id)
            .flatMap((packet) => f.protocol.decode(sync.rsp, packet.payload).pet_infos?.pets ?? [])
            .find((pet) => pet.guid === guid)
        assertIdle(wire)
        if (legacy) assert.equal(f.state().pets.find((pet) => pet.guid === guid).work_status, undefined)
        const release = () => f.call('DelPet', { pet_list: [guid] })
        assert.throws(release, /locked/)
        f.call('PetLock', { guid, lock_operate: false })
        release()
        assert(!f.state().pets.some((pet) => pet.guid === guid))
    })
}
