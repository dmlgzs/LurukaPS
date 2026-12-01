import test from 'node:test'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { hatchSuccessProgress } from '../src/hatch-effects.js'
import { journeyModel } from '../src/journey.js'

test('current hatching journey restores retained success facts and counts a real6111 claim only once', () => {
    const f = setupHatchWorker('journey-hatching-current'),
        encode = f.protocol.encode,
        targets = () => f.state().journey.targets,
        progress = () => f.state().hatchSuccessProgress
    try {
        const model = journeyModel(f.tables)
        assert(model.byTarget.get(2030028).supported)
        assert(model.byTarget.get(2030029).supported)
        assert(f.state().pets.length > 10, 'sandbox inventory is not proof of incubation')
        assert.equal(progress().count, 0)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted old-save checkpoint: nine retained successful receipts,
            // not nine incubations played by this minimal test or current pets.
            state.hatchReceipts = Object.fromEntries(
                Array.from({ length: 9 }, (_, i) => {
                    const eggGuid = 10000 + i
                    return [
                        f.build().guid + ':' + eggGuid,
                        {
                            buildGuid: f.build().guid,
                            eggGuid,
                            productGuid: 10000 + i,
                            petGuid: String(9007199254741000n + BigInt(i)),
                            petId: 500023,
                            triggered: [],
                        },
                    ]
                }),
            )
            delete state.hatchSuccessProgress
        })
        f.start()
        assert.equal(progress().count, 9)
        assert.equal(targets()[2030028].value, 1)
        assert.equal(targets()[2030028].complete, true)
        assert.equal(targets()[2030029].value, 9)
        assert.equal(targets()[2030029].complete, false)
        const job = f.jobs()[0]
        f.start(f.eggIds[1])
        const cancelled = f.jobs().find((row) => row.eggGuid === f.eggIds[1])
        f.call('ProductCancel', { guid: f.build().guid, product_guids: [cancelled.guid] })
        assert.equal(progress().count, 9, 'start and cancellation are not successes')
        f.advance(job.seconds)
        assert.equal(progress().count, 9, 'completion without receiving the pet does not count')
        const request = { guid: f.build().guid, product_guids: [job.guid] },
            frame = f.frame('ProductFinish', request),
            before = f.state(),
            responseType = f.protocol.byId.get(6111).rsp
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('hatch-journey encode rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.dispatch(frame), /hatch-journey encode rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().hatchSuccessProgress, before.hatchSuccessProgress)
        assert.deepEqual(f.state().hatchReceipts, before.hatchReceipts)
        assert.equal(f.state().pets.length, before.pets.length)
        const packets = f.dispatch(frame),
            reward = packets.find((packet) => packet.id === 6111).data.reward.rewards[0],
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            synced = packets
                .find((packet) => packet.id === syncId)
                .data.journey_target.find((row) => row.target_id === 2030029)
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === 6111))
        assert.equal(reward.itemtype, 5)
        assert(f.state().pets.some((pet) => pet.guid === reward.guid))
        assert.equal(progress().count, 10)
        assert.equal(synced.target_progress[0].condition_val, 10)
        assert.equal(synced.target_reward_status, 1)
        assert.equal(targets()[2030029].complete, true)
        f.call('ProductFinish', request)
        assert.equal(progress().count, 10, 'fresh retry does not count a receipt twice')
        const retained = structuredClone(f.state())
        retained.pets = []
        retained.hatchReceipts = {}
        assert.equal(
            hatchSuccessProgress(retained).count,
            10,
            'retention or released pets do not erase accepted progress',
        )
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
