import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { migratePetReferences, petReferenceAllocationFloor } from '../src/pet-guid-references.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('first owned glider and saddle initialize the air wheel, preserve later choices and repair the old missing default', () => {
    const f = petModelFixture('solo-first-saddle-auto-mount')
    const give = (type, id) => f.call('GMCommand', modelCommand('give', [type, id, 1]))
    const decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        assert.equal(f.state().starterProfile.mode, 'normal')
        // This case covers pet-after-saddle ordering. Normal accounts now
        // start locked; the real chest-before/after order has its own case.
        give(25, 500022)
        give(25, 500024)
        const ground = f.owned(500022)
        f.call('PetSetRoulettePos', { guid: ground.guid, pos: 1 })
        // A narrow ownership checkpoint: the same current 500297 from the
        // main-task EquipPet action, not a replay of the whole prologue.
        const before = f.state(),
            encode = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoRideMountInfo') throw Error('injected-first-flight-sync')
                return encode.call(this, name, data, ...args)
            }
            assert.throws(() => give(5, 500297), /injected-first-flight-sync/)
        } finally {
            f.game.packet = encode
        }
        assert.deepEqual(f.state(), before, 'Grant, identity, wheel and defaults roll back together')
        const packets = give(5, 500297),
            glider = f.state().pets.find((pet) => pet.config_id === 500297),
            mountIndex = packets.findIndex((packet) => packet.id === 6565),
            petIndex = packets.findIndex((packet) => packet.id === 6517),
            info = decode(packets[mountIndex])
        assert.equal(f.tables.find('mount', glider.config_id).unlock, 500024)
        assert.equal(glider.roulette_pos, 2, 'Existing ground-wheel slot remains intact')
        assert.equal(info.ride_id, ground.guid)
        assert.equal(info.last_fly_ride_id, glider.guid)
        assert.equal(info.last_ride_id, ground.guid)
        assert.deepEqual(info.pet_2_ids, [{ pet_id: 500297, pet_guids: [glider.guid] }])
        assert(
            petIndex >= 0 && mountIndex > petIndex,
            'Resolve pet GUIDs before the mount receiver and its guide event',
        )
        assert(mountIndex < packets.findIndex((packet) => packet.id === f.protocol.byName.get('CSProtoGMCommand').id))

        const later = give(25, 500072)
            .filter((packet) => packet.id === 6565)
            .map(decode)
        assert(later.length)
        for (const info of later) {
            assert.equal(info.ride_id, ground.guid)
            assert.equal(info.last_fly_ride_id, glider.guid, 'A saddle-only reward must not reset the fly choice')
        }
        const selected = f.state().mountLastFlyRideId
        give(5, 500023)
        assert.equal(
            f.state().mountLastFlyRideId,
            selected,
            'Later flyable acquisitions do not replace a valid preference',
        )

        f.store.transact(f.session.id, 0, (draft) => {
            const point = f.tables.get('world_borthpos').find((row) => row.cityId === 100)
            assert(point)
            Object.assign(draft.world, f.tables.position(point))
        })
        f.call('WorldMapPlayerStatus', { status: 1, arg: glider.guid, doRecord: true })
        assert.equal(f.state().mountLastRideId, glider.guid)
        assert.equal(f.state().mountLastFlyRideId, glider.guid)
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })
        f.call('WorldMapPlayerStatus', { status: 1, arg: ground.guid, doRecord: true })
        assert.equal(f.state().mountLastRideId, ground.guid)
        assert.equal(f.state().mountLastFlyRideId, glider.guid, 'A ground ride retains the air preference')
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })

        const autoFly = () => f.call('WorldMapPlayerStatus', { status: 1, arg: glider.guid, doRecord: false })
        const checkAutoFly = (packets) => {
            const selection = packets.filter((p) => p.id === 6565)
            assert.equal(selection.length, 1)
            assert(packets.indexOf(selection[0]) < packets.findIndex((p) => p.id === 9117))
            const info = decode(selection[0])
            assert.equal(info.ride_id, glider.guid)
            assert.equal(info.last_fly_ride_id, glider.guid)
            assert.equal(info.last_ride_id, ground.guid)
            assert.deepEqual(info.mount_saddlerys, [])
        }
        checkAutoFly(autoFly())
        assert(!autoFly().some((p) => p.id === 6565))
        const leave = () => f.call('WorldMapPlayerStatus', { status: 0, arg: '0', doRecord: true })
        assert(!leave().some((p) => p.id === 6565))
        checkAutoFly(autoFly())
        leave()

        // Old normal save observed on UID16: owns the story glider and saddle,
        // but no glider wheel slot or stored flight GUID. No live save writes.
        f.store.transact(f.session.id, 0, (draft) => {
            for (const pet of draft.pets) if ([500023, 500297].includes(pet.config_id)) pet.roulette_pos = 0
            delete draft.mountLastFlyRideId
            delete draft.mountFlightDefaultsVersion
        })
        const entry = f.protocol.byName.get('CSProtoEnterGame'),
            login = f.game.dispatch(
                {},
                {
                    id: entry.id,
                    seq: 1,
                    payload: f.protocol.encode(entry.req, { open_id: f.name }),
                },
            ),
            repaired = decode(login.find((packet) => packet.id === 6565))
        assert.equal(repaired.last_fly_ride_id, glider.guid)
        assert.equal(f.state().pets.find((pet) => pet.guid === glider.guid).roulette_pos, 2)
        assert.equal(f.state().mountFlightDefaultsVersion, 1)

        const refs = structuredClone(f.state()),
            replacement = permanentPetGuid(f.session.id, 0xfffffe)
        refs.mountLastRideId = glider.guid
        migratePetReferences(refs, { [glider.guid]: replacement }, f.protocol)
        assert.equal(refs.mountLastFlyRideId, replacement)
        assert.equal(refs.mountLastRideId, replacement)
        assert(petReferenceAllocationFloor(refs, f.protocol) > 0xfffffe)
    } finally {
        f.store.close()
    }
})
