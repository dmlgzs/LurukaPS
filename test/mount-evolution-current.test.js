import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { syncLinkPower } from '../src/currency.js'
import { AdminGM } from '../src/admin-gm.js'

test('removing a glider survives unrelated grants and offline saddle grants select the newly unlocked pet', () => {
    const f = petModelFixture('mount-respect-empty-wheel')
    try {
        const give = (type, id) => f.call('GMCommand', modelCommand('give', [type, id, 1]))
        give(25, 500024)
        const removed = f.owned(500297)
        assert.equal(removed.roulette_pos, 1)
        f.call('PetRemoveRoulettePos', { u32: 1 })
        give(25, 500022)
        assert.equal(f.state().mountLastFlyRideId, '0')
        const fresh = f.owned(500026)
        assert.equal(f.state().mountLastFlyRideId, '0')
        const gm = new AdminGM({
            game: f.game,
            store: f.store,
            protocol: f.protocol,
            gmEnabled: true,
            connection: () => null,
        })
        const result = gm.execute({
            playerId: Number(f.session.id),
            command: 'give',
            args: ['25', '500026', '1'],
            requestId: 'offline-saddle-current',
            expectedOnline: false,
        })
        assert.equal(result.status, 200, result.body.message)
        const saved = f.state()
        assert.equal(saved.pets.find((p) => p.guid === removed.guid).roulette_pos, 0)
        assert.equal(saved.pets.find((p) => p.guid === fresh.guid).roulette_pos, 1)
        assert.equal(saved.mountLastFlyRideId, fresh.guid)
    } finally {
        f.store.close()
    }
})

test('6510 unlocks flight on the same GUID after obtaining the saddle first, before the evolution callback', () => {
    const f = petModelFixture('mount-evolution-early-saddle')
    try {
        const giveSaddle = (id) => f.call('GMCommand', modelCommand('give', [25, id, 1]))
        const rule = f.tables.get('pet_rank').find((r) => r.petId === 500055)
        const saddle = f.tables.find('mount', rule.nextPetId).unlock
        const pet = f.owned(rule.petId)
        giveSaddle(saddle)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = rule.levelNeed
            syncLinkPower(f.tables, s)
            s.pets.find((p) => p.guid === pet.guid).lv = rule.levelNeed
        })
        const before = f.state()
        assert.equal(before.mountLastFlyRideId, '0')
        const packets = f.call('RankUpPet', { u64: pet.guid })
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const mounts = packets.filter((p) => p.id === 6565)
        assert.equal(mounts.length, 1)
        const profile = packets.find(
            (p) =>
                p.id === 6517 &&
                decode(p).pet_infos.pets.some(
                    (row) => row.guid === pet.guid && row.config_id === rule.nextPetId && row.roulette_pos === 1,
                ),
        )
        assert(profile && packets.indexOf(profile) < packets.indexOf(mounts[0]))
        assert(packets.indexOf(mounts[0]) < packets.findIndex((p) => p.id === 6510))
        const info = decode(mounts[0])
        assert.equal(info.last_fly_ride_id, pet.guid)
        assert.deepEqual(info.pet_2_ids, [{ pet_id: rule.nextPetId, pet_guids: [pet.guid] }])
        assert.deepEqual(info.mount_saddlerys, before.mountSaddles)
        assert.equal(f.state().pets.length, before.pets.length)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        const again = decode(login.find((p) => p.id === 6565))
        assert.equal(again.last_fly_ride_id, pet.guid)
        assert.deepEqual(again.pet_2_ids, [])
    } finally {
        f.store.close()
    }
})
