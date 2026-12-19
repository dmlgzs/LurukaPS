import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'

const eventId = 101012,
    origin = 101,
    destination = 6304011,
    destinationPoint = 630401101
function setup(name) {
    const f = petModelFixture(name)
    f.store.transact(f.session.id, 0, (state) => {
        state.tasks = []
        Object.assign(state.world, f.tables.position(f.tables.find('world_borthpos', 1013930)), { client_loaded: true })
    })
    f.call('WorldEcologyReset')
    f.call('WorldEcologyStep', { id: eventId, step: 1 })
    f.call('WorldEcologyStep', { id: eventId, step: 2 })
    return f
}
const syncs = (f, packets) =>
    packets
        .filter((packet) => packet.id === f.protocol.byName.get('CSProtoWorldEcologySync').id)
        .map((packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload))

test('accepted scene transfer retires ecology before CutWorld; delayed9191 cannot advance or reward the departed event', () => {
    const f = setup('ecology-scene-transfer-current')
    try {
        const previous = structuredClone(f.state()),
            encode = f.protocol.encode,
            transfer = () => f.call('GMCommand', modelCommand('tp', [destinationPoint]))
        f.store.flushPending()
        const disk = committedPlayer(f.store, f.session.id)
        f.protocol.encode = function (schema, value, ...args) {
            if (schema === f.protocol.byName.get('CSProtoWorldEcologySync').rsp) throw Error('ecology-departure-codec')
            return encode.call(this, schema, value, ...args)
        }
        try {
            assert.throws(transfer, /ecology-departure-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), previous)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        const packets = transfer(),
            retiredIndex = packets.findIndex(
                (packet) => packet.id === f.protocol.byName.get('CSProtoWorldEcologySync').id,
            ),
            worldIndex = packets.findIndex((packet) => packet.id === f.protocol.byName.get('CSProtoWorldMapSync').id)
        assert(retiredIndex >= 0 && worldIndex > retiredIndex)
        assert(syncs(f, packets).some((sync) => sync.del_event.includes(eventId)))
        assert.equal(f.state().world.map_id, destination)
        assert.equal(f.state().world.scene_transition.from_map_id, origin)
        assert(f.state().world.scene_transition.ecology_ids.includes(eventId))
        assert(!f.state().ecology.visible.includes(eventId))
        const ecology = structuredClone(f.state().ecology)
        for (const step of [1, 0]) {
            const response = f.call('WorldEcologyStep', { id: eventId, step })
            assert(syncs(f, response).some((sync) => sync.del_event.includes(eventId)))
            assert.deepEqual(f.state().ecology, ecology)
        }
        assert.throws(
            () => f.call('WorldEcologyGetReward', { id: eventId }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        assert.throws(
            () => f.call('WorldEcologyStep', { id: 100002, step: 1 }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        f.call('WorldEcologyReset')
        assert.deepEqual(f.state().ecology.visible, [])
        f.call('MultiCampaignPlayerLoaded')
        assert.equal(f.state().world.scene_transition, undefined)
        assert.throws(
            () => f.call('WorldEcologyStep', { id: eventId, step: 1 }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        f.call('GMCommand', modelCommand('tp', [1013930]))
        f.call('WorldEcologyReset')
        assert.deepEqual(f.state().ecology.events[eventId], previous.ecology.events[eventId])
        assert.deepEqual(f.state().ecology.progress[eventId], previous.ecology.progress[eventId])
        f.call('WorldEcologyStep', { id: eventId, step: 3 })
        assert.equal(f.state().ecology.events[eventId].step, 3)
    } finally {
        f.store.close()
    }
})

test('an arbitrary wrong-world report without a published departure receipt remains rejected', () => {
    const f = setup('ecology-scene-no-admission-current')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            // A stored historical event is not an authorized scene transfer.
            state.world.map_id = destination
            state.world.client_loaded = false
            delete state.world.scene_transition
        })
        const before = structuredClone(f.state())
        assert.throws(
            () => f.call('WorldEcologyStep', { id: eventId, step: 1 }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})
