import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { ownedMountSaddles } from '../src/mounts.js'

test('normal starter unlocks its first air mount from the current prologue chest and retains explicit old ownership', () => {
    const f = petModelFixture('solo-current-first-saddle-chest'),
        catalog = new WorldObjectCatalog(f.tables),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        assert.deepEqual(f.state().mountSaddles, [])
        assert.deepEqual(decode(f.entryPackets.find((packet) => packet.id === 6565)).mount_saddlerys, [])
        f.call('GMCommand', modelCommand('give', [5, 500297, 1]))
        const glider = f.state().pets.find((pet) => pet.config_id === 500297)
        assert.equal(glider.roulette_pos, 0, 'Owning the pet before its actual saddle does not unlock riding')
        assert.equal(f.state().mountLastFlyRideId, '0')
        f.call('GMCommand', modelCommand('give', [25, 500072, 1]))
        assert.deepEqual(f.state().mountSaddles, [500072], 'One unrelated saddle does not grant the whole catalogue')
        assert.equal(f.state().mountLastFlyRideId, '0')

        const { row, pos } = catalog.object(102, 300000)
        assert.equal(row.statusReward, '16026')
        assert.deepEqual(
            catalog.drops(16026, () => 0),
            [{ itemtype: 25, itemid: 500024, itemnum: 1 }],
        )
        f.store.transact(f.session.id, 0, (draft) => {
            draft.world.map_id = 102
            draft.world.pos = pos
        })
        const request = { objs: [{ obj: { obj_id: row.id, complete: true }, interact_type: 0 }] },
            before = f.state(),
            publisher = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoRideMountInfo') throw Error('injected-first-saddle-chest')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('WorldObjInteract', request), /injected-first-saddle-chest/)
        } finally {
            f.game.packet = publisher
        }
        assert.deepEqual(f.state(), before, 'Claim, saddle and automatic mount roll back as one transaction')
        const packets = f.call('WorldObjInteract', request),
            infoIndex = packets.findIndex((packet) => packet.id === 6565),
            info = decode(packets[infoIndex])
        assert.deepEqual(f.state().mountSaddles, [500072, 500024])
        assert.equal(f.state().pets.find((pet) => pet.guid === glider.guid).roulette_pos, 1)
        assert.equal(info.last_fly_ride_id, glider.guid)
        assert.deepEqual(info.pet_2_ids, [{ pet_id: 500297, pet_guids: [glider.guid] }])
        assert.deepEqual(info.mount_saddlerys, [500072, 500024])
        assert(infoIndex > packets.findIndex((packet) => packet.id === 6517))
        assert(infoIndex < packets.findIndex((packet) => packet.id === 9133))
        assert(f.state().worldObjects['102:300000'].claims.complete)
        const again = f.call('WorldObjInteract', request)
        assert(!again.some((packet) => packet.id === 6565), 'A repeat chest claim does not repeat unlock events')
        assert.deepEqual(f.state().mountSaddles, [500072, 500024])

        const old = structuredClone(f.state()),
            all = f.tables.get('mount_saddle').map((row) => row.id)
        old.mountSaddles = [...all]
        assert.deepEqual(ownedMountSaddles(f.tables, old), all, 'Previously explicit ownership is not reclaimed')
        delete old.mountSaddles
        assert.deepEqual(
            ownedMountSaddles(f.tables, old),
            [],
            'An old normal save does not inherit the sandbox fallback',
        )
        delete old.starterProfile
        assert.deepEqual(ownedMountSaddles(f.tables, old), all, 'Unversioned legacy all-open semantics remain intact')
    } finally {
        f.store.close()
    }
})
