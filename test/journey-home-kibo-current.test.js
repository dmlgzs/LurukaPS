import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchFixture } from './ranch-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { newRanchProductionSlot, ranchWorkerLimit } from '../src/ranch.js'
import { homeKiboProgressValue } from '../src/home-kibo-progress.js'
import { guidedConditionValue } from '../src/guided-conditions.js'
import { workerAssignmentProgressValue } from '../src/worker-assignment-progress.js'

test('current ranch assignments separate hub workers from pasture members and complete the tenth-pet journey', () => {
    const f = ranchFixture('journey-home-kibo-current', { pets: 11 }),
        encode = f.protocol.encode,
        { tables } = f,
        raw = (mode, state = f.state()) => homeKiboProgressValue(tables, state, [12070, mode, 10]),
        target = () => f.state().journey.targets[2030030]
    let collector, hubPeers
    try {
        f.store.transact(f.session.id, 0, (state) => {
            const additions = grantRewards(tables, state, [{ itemtype: 5, itemid: 500023, itemnum: 3 }], 0, {
                randomInt: () => 0,
            })
            collector = additions[0].guid
            hubPeers = additions.slice(1).map((row) => row.guid)
            const ranch = state.home.ranches[201],
                capacity = Number(
                    tables.get('game').find((row) => row.title === 'HOME_PET_RANCH_PRODUCE_ATTRIBUTE').value,
                )
            // Trusted nine-member checkpoint uses the real slot/clock producer;
            // the test does not claim to have played nine assignments.
            ranch.product_pets = f.pets.slice(0, 9).map((guid, index) => {
                const pet = state.pets.find((row) => row.guid === guid)
                Object.assign(pet, { work_status: 6, work_build: ranch.block_id, capacity_id: capacity })
                return newRanchProductionSlot(tables, state, pet, index + 1, f.now())
            })
            state.petRevision = (state.petRevision ?? 0) + 1
            state.homeRevision = (state.homeRevision ?? 0) + 1
        })
        assert(ranchWorkerLimit(tables, f.state()) >= 10)
        f.call('PetStationInHomeHub', { pet_guid: collector, type: 0 })
        assert.equal(raw(1), 1)
        assert.equal(raw(2), 9)
        assert.equal(target().value, 9)
        for (const pet_guid of hubPeers) f.call('PetStationInHomeHub', { pet_guid, type: 0 })
        assert.equal(raw(1), 3)
        f.call('RanchSetPetOption', { block_id: 201, work_type: 2, slot: 0, pet_guid: collector })
        assert.equal(f.state().pets.find((row) => row.guid === collector).work_status, 6)
        assert.equal(raw(1), 3, 'a busy hub collector remains stationed alongside the two idle members')
        assert.equal(raw(2), 9, 'the collector is not a pasture production slot')
        assert.equal(tables.find('task_condition', 1060108).condition, '12070|1|3')
        assert.equal(guidedConditionValue(1060108, f.state()), 3)
        const legacy = structuredClone(f.state())
        // Legacy small GUIDs can be numbers in the hub and strings in slots.
        const oldProducer = legacy.pets.find((row) => row.guid === f.pets[0])
        oldProducer.guid = '17'
        oldProducer.labor_infos = [{ labor_id: 3, labor_grade: 20 }]
        legacy.home.ranches[201].product_pets.find((row) => row.pet_guid === f.pets[0]).pet_guid = '17'
        legacy.home.stationPets.push(17)
        assert.equal(raw(1, legacy), 3)
        assert.equal(workerAssignmentProgressValue(tables, legacy, [12247, 3, 1]), 0)
        const before = f.state(),
            request = { block_id: 201, work_type: 1, slot: 10, pet_guid: f.pets[9] },
            responseType = f.protocol.byName.get('CSProtoRanchSetPetOption').rsp
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('ranch-journey encode rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('RanchSetPetOption', request), /ranch-journey encode rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().home.ranches, before.home.ranches)
        assert.equal(target().value, 9)
        const packets = f.call('RanchSetPetOption', request),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            sync = f.protocol
                .decode('SCJourneySync', packets.find((packet) => packet.id === syncId).payload)
                .journey_target.find((row) => row.target_id === 2030030),
            ack = f.protocol.byName.get('CSProtoRanchSetPetOption').id
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === ack))
        assert.equal(raw(2), 10)
        assert.equal(raw(1), 3)
        assert.equal(sync.target_progress[0].condition_val, 10)
        assert.equal(sync.target_reward_status, 1)
        assert.equal(target().complete, true)
        f.call('RanchSetPetOption', request) // New click toggles this producer out.
        assert.equal(raw(2), 9)
        assert.equal(target().complete, true)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
