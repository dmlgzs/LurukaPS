import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('1018 freezes both wheel editors during combat and permits each independent slot after exit', () => {
    const f = petModelFixture('mount-wheel-combat')
    try {
        f.call('GMCommands', {
            cmds: [
                modelCommand('give', [25, 500022, 1]),
                modelCommand('give', [5, 500022, 1]),
                modelCommand('give', [41, 500930, 1]),
            ],
        })
        const pet = f.state().pets.find((p) => p.config_id === 500022)
        const vehicle = f.state().vehicles.find((v) => v.conf_id === 500930)
        const setPet = (pos) => f.call('PetSetRoulettePos', { guid: pet.guid, pos })
        const setVehicle = (pos) => f.call('SetVehicleRoulettePos', { guid: vehicle.guid, pos })
        const removePet = () => f.call('PetRemoveRoulettePos', { u32: 1 })
        const removeVehicle = () => f.call('RemoveVehicleRoulettePos', { u32: 1 })
        setPet(1)
        setVehicle(1)
        const enemy = ((3n << 56n) | 12345n).toString()
        f.call('ObjHatredIncSync', {
            inc: true,
            info: { id: enemy, target_obj_ids: [], player_obj_ids: [f.session.id] },
        })
        const before = structuredClone(f.state())
        const blocked = { code: ErrorCode.PlayerInFight, message: f.tables.find('fight_prohibit', 1018).words }
        assert.throws(() => setPet(2), blocked)
        assert.throws(() => setVehicle(2), blocked)
        assert.throws(removePet, blocked)
        assert.throws(removeVehicle, blocked)
        assert.deepEqual(f.state(), before)
        f.call('HatredResetToHomeSync', { obj_id: enemy })
        removePet()
        assert.equal(f.state().mountRideId, vehicle.guid)
        removeVehicle()
        assert.equal(f.state().mountRideId, '0')
    } finally {
        f.store.close()
    }
})

test('6591 keeps flight on the last vehicle wheel by slot, then falls back to the Kibo wheel', () => {
    const f = petModelFixture('mount-vehicle-flight-wheel')
    try {
        f.call('GMCommands', {
            cmds: [
                [25, 500024],
                [5, 500297],
                [41, 500928],
                [41, 500929],
                [41, 500953],
            ].map(([type, id]) => modelCommand('give', [type, id, 1])),
        })
        const [glider, later, earlier] = f.state().vehicles
        const chick = f.state().pets.find((pet) => pet.config_id === 500297)
        for (const [vehicle, pos] of [
            [glider, 5],
            [later, 7],
            [earlier, 2],
        ]) {
            f.call('SetVehicleRoulettePos', { guid: vehicle.guid, pos })
        }
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('WorldMapPlayerStatus', { status: 1, arg: glider.guid, doRecord: true })
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })
        assert.equal(f.state().mountLastFlyRideId, glider.guid)
        for (const [pos, next] of [
            [5, earlier],
            [2, later],
            [7, chick],
        ]) {
            const packets = f.call('RemoveVehicleRoulettePos', { u32: pos })
            const sync = packets.find((p) => p.id === 6565)
            assert(sync && packets.indexOf(sync) < packets.findIndex((p) => p.id === 6591))
            const data = f.protocol.decode(f.protocol.byId.get(6565).rsp, sync.payload)
            assert.equal(data.last_fly_ride_id, next.guid)
            assert.equal(data.last_ride_id, glider.guid)
            assert.equal(f.state().mountLastFlyRideId, next.guid)
        }
    } finally {
        f.store.close()
    }
})

test('6560 uses the shared saddle key and 6561 protects the actual rider before publishing only edited slots', () => {
    const f = petModelFixture('saddle-shared-wheel')
    try {
        const give = (type, id, n = 1) => f.call('GMCommand', modelCommand('give', [type, id, n]))
        give(5, 500297, 3)
        const [first, second, other] = f.state().pets
        const place = (p, pos) => f.call('PetSetRoulettePos', { guid: p.guid, pos })
        const remove = (u32) => f.call('PetRemoveRoulettePos', { u32 })
        const locked = structuredClone(f.state())
        assert.throws(() => place(first, 1), { code: ErrorCode.InvalidLogic })
        assert.deepEqual(f.state(), locked)
        give(25, 500024)
        assert.equal(f.state().mountLastFlyRideId, first.guid)
        place(second, 2)
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const ride = (status) =>
            f.call('WorldMapPlayerStatus', { status, arg: status ? first.guid : '0', doRecord: true })
        ride(1)
        const mounted = structuredClone(f.state())
        assert.throws(() => place(second, 1), { code: ErrorCode.IsInMountStatus })
        assert.throws(() => place(first, 3), { code: ErrorCode.IsInMountStatus })
        assert.throws(() => remove(1), { code: ErrorCode.IsInMountStatus })
        assert.deepEqual(f.state(), mounted)
        const packets = place(other, 2)
        const sync = packets.find((p) => p.id === 6517)
        assert(sync && packets.indexOf(sync) < packets.findIndex((p) => p.id === 6560))
        const rows = f.protocol.decode('SCPetInfoSync', sync.payload).pet_infos.pets
        assert.deepEqual(
            rows.map((row) => [row.guid, row.roulette_pos]),
            [
                [second.guid, 0],
                [other.guid, 2],
            ],
        )
        assert.equal(f.state().world.mount, first.guid)
        ride(0)
        const removed = remove(1)
        assert(removed.findIndex((p) => p.id === 6517) < removed.findIndex((p) => p.id === 6561))
        assert.equal(f.state().mountRideId, other.guid)
        assert.equal(f.state().mountLastFlyRideId, other.guid)
        assert.throws(() => remove(1), { code: ErrorCode.MountNotInRoulette })
    } finally {
        f.store.close()
    }
})

test('current mount-wheel callbacks see free-slot availability and selection changes before success', () => {
    const f = petModelFixture('solo-current-mount-wheel-callback')
    try {
        f.call('GMCommand', modelCommand('give', [25, 500024, 1]))
        f.call('GMCommand', modelCommand('give', [5, 500297, 8]))
        // A valid full-wheel checkpoint from eight real current instances;
        // no full prologue or eight separate UI setup requests are replayed.
        f.store.transact(f.session.id, 0, (draft) => {
            draft.pets.forEach((pet, index) => {
                pet.roulette_pos = index + 1
            })
        })
        const connection = {},
            login = f.call('EnterGame', { open_id: f.name }, connection),
            decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
            pets = f.state().pets,
            initialPets = decode(login.find((packet) => packet.id === 6517)),
            initialMount = decode(login.find((packet) => packet.id === 6565)),
            cache = new Map(initialPets.pet_infos.pets.map((pet) => [pet.guid, pet])),
            call = (name, request) => f.call(name, request, connection)
        let ride = initialMount.ride_id,
            fly = initialMount.last_fly_ride_id
        const consume = (packets, ack, free, selected) => {
            let acknowledged = false
            for (const packet of packets) {
                const entry = f.protocol.byId.get(packet.id),
                    data = f.protocol.decode(entry.rsp, packet.payload)
                if (entry.name === 'CSProtoPetInfoSync')
                    for (const pet of data.pet_infos?.pets ?? [])
                        cache.set(pet.guid, { ...cache.get(pet.guid), ...pet })
                if (entry.name === 'CSProtoRideMountInfo') {
                    ride = data.ride_id
                    fly = data.last_fly_ride_id
                }
                if (packet.id === ack) {
                    const slots = new Set([...cache.values()].map((pet) => pet.roulette_pos)),
                        canAdd = Array.from({ length: 8 }, (_, index) => index + 1).some((pos) => !slots.has(pos))
                    assert.equal(canAdd, free, 'Current page callback must read the new full/available wheel state')
                    assert.equal(ride, selected)
                    assert.equal(fly, selected)
                    acknowledged = true
                }
            }
            assert(acknowledged)
        }
        consume(call('PetRemoveRoulettePos', { u32: 8 }), 6561, true, pets[0].guid)
        consume(call('PetSetRoulettePos', { guid: pets[7].guid, pos: 8 }), 6560, false, pets[0].guid)

        const before = f.state(),
            publisher = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoRideMountInfo') throw Error('injected-mount-wheel-selection')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => call('PetRemoveRoulettePos', { u32: 1 }), /injected-mount-wheel-selection/)
        } finally {
            f.game.packet = publisher
        }
        assert.deepEqual(f.state(), before)
        consume(call('PetRemoveRoulettePos', { u32: 1 }), 6561, true, pets[1].guid)
    } finally {
        f.store.close()
    }
})
