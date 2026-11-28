import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { observePetExploration } from '../src/pet-exploration.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('current owned-pet exploration credits table25/35 once, follows6517 beforeACK, survives release and recovers owned old saves', () => {
    const f = petModelFixture('pet-exploration-current'),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        map = () => f.state().exploration.map_info.find((r) => r.map_id === 100),
        grant = (id) => f.call('GMCommand', modelCommand('give', [5, id, 1]))
    try {
        assert.equal(f.state().pets.length, 0)
        const unearned = structuredClone(f.state())
        unearned.recordPets = [500126]
        unearned.pets = [
            { guid: permanentPetGuid(f.session.id + 1, 1), type: 1, config_id: 500126 },
            { guid: permanentPetGuid(f.session.id, 1), type: 2, config_id: 500126 },
        ]
        assert.equal(
            observePetExploration(f.tables, unearned, 1800000000),
            null,
            'foreign, temporary and old catalog-only pets are not currently owned permanent specimens',
        )
        const before = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('pet-exploration-encode-rollback')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => grant(500126), /pet-exploration-encode-rollback/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        const packets = grant(500126),
            info = packets.find((p) => p.id === 9125),
            reward = decode(info),
            ack = f.protocol.byName.get('CSProtoGMCommand').id
        assert.deepEqual(reward.mission_info, [{ exploration_id: 100001501, num: 1, complete: true }])
        assert.equal(reward.map_info[0].exp, 25)
        assert.equal(reward.map_info[0].lv, 0)
        assert(packets.findIndex((p) => p.id === 6517) < packets.indexOf(info))
        assert(packets.indexOf(info) < packets.findIndex((p) => p.id === ack))
        assert(!grant(500126).some((p) => p.id === 9125), 'second instance is not a second goal completion')
        const rare = grant(500220),
            rareGoals = decode(rare.find((p) => p.id === 9125)).mission_info
        assert.deepEqual(
            rareGoals.map((g) => g.exploration_id).sort(),
            [100001901, 100002901, 100003901, 100004901, 100005901],
        )
        assert.equal(map().exp, 25 + 5 * 35, 'distinct area goals use their own35 table experience')
        const ordinary = f.state().pets.filter((p) => p.config_id === 500126)
        for (const pet of ordinary) f.call('PetLock', { guid: pet.guid, lock_operate: false })
        const released = f.call('DelPet', { pet_list: ordinary.map((p) => p.guid) })
        assert(!released.some((p) => p.id === 9125))
        assert.equal(map().exp, 200)
        assert(f.state().exploration.mission_info.find((m) => m.exploration_id === 100001501).complete)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(map().exp, 200)
        // Trusted legacy checkpoint: still owns500220 but lacks this old
        // producer's progress. Released500126 only has catalog history.
        f.store.transact(f.session.id, 0, (state) => {
            state.exploration = { map_info: [], mission_info: [] }
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(map().exp, 175)
        assert.equal(f.state().exploration.mission_info.length, 5)
        assert(!f.state().exploration.mission_info.some((m) => m.exploration_id === 100001501))
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(map().exp, 175)
    } finally {
        f.store.close()
    }
})
