import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPetFromSpecimen, petData } from '../src/pets.js'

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
