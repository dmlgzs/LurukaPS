import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchFixture } from './ranch-fixture.js'
import { modelCommand } from './pet-model-fixture.js'

test('6560 releases an independent ranch producer before the callback and the following 6552 is harmless', () => {
    const f = ranchFixture('mount-ranch-producer', { automation: true })
    try {
        const give = (type, id) => f.call('GMCommand', modelCommand('give', [type, id, 1]))
        give(25, f.tables.find('mount', 500026).unlock)
        give(5, 500026)
        const mount = () => f.state().pets.find((p) => p.config_id === 500026)
        const guid = mount().guid
        const ranch = () => f.state().home.ranches[201]
        f.assign(guid, 1)
        f.assign(f.pets[0], 2)
        assert.equal(mount().work_status, 6)
        assert(!f.state().home.stationPets.includes(guid))
        f.elapse(f.productionPeriod())
        f.tick()
        const before = structuredClone(ranch())
        assert(before.drops.length)
        const packets = f.call('PetSetRoulettePos', { guid, pos: 1 })
        const ack = packets.findIndex((p) => p.id === 6560)
        assert(ack > 0)
        assert.equal(mount().work_status, 0)
        assert.equal(mount().roulette_pos, 1)
        assert.equal(f.state().mountLastFlyRideId, guid)
        assert.deepEqual(
            ranch().product_pets,
            before.product_pets.filter((p) => p.pet_guid !== guid),
        )
        assert.deepEqual(ranch().drops, before.drops)
        const updates = packets.slice(0, ack)
        for (const id of [6517, 6102, 6565])
            assert(
                updates.some((p) => p.id === id),
                'missing update ' + id,
            )
        const profiles = updates.filter((p) => p.id === 6517)
        assert.equal(profiles.length, 1)
        const profile = f.protocol
            .decode(f.protocol.byId.get(6517).rsp, profiles[0].payload)
            .pet_infos.pets.find((p) => p.guid === guid)
        assert.equal(profile.work_status, 0)
        assert.equal(profile.roulette_pos, 1)
        f.call('PetStationInHomeHub', { pet_guid: guid, type: 1 })
        assert.equal(mount().roulette_pos, 1)
        assert.equal(mount().work_status, 0)
        assert.equal(ranch().product_pets.length, 1)
    } finally {
        f.close()
    }
})
