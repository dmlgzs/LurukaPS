import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current11221 admits owned vehicle32 presentation without changing riding state and rejects unowned or broken sources atomically', () => {
    const f = petModelFixture('vehicle-presentation-current'),
        { protocol } = f,
        schema = protocol.byId.get(11222).rsp,
        encode = protocol.encode,
        disk = () => f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state
    try {
        const row = f.tables.find('vehicle', 500930)
        assert(row && f.tables.find('unit', row.unitId) && f.tables.find('template_value', row.baseAttributeId))
        f.call('GMCommand', modelCommand('give', [41, row.id, 1]))
        const vehicle = f.state().vehicles.find((entry) => entry.conf_id === row.id)
        assert.equal(BigInt(vehicle.guid) >> 56n, 32n)
        f.store.transact(f.session.id, 0, (state) => {
            const point = f.tables.get('world_borthpos').find((entry) => entry.cityId === 100)
            assert(point && f.tables.find('world_city', point.cityId).mountAvailable > 0)
            Object.assign(state.world, f.tables.position(point))
        })
        f.call('WorldMapPlayerStatus', { status: 1, arg: vehicle.guid })
        assert.equal(f.state().world.mount, vehicle.guid)
        const request = {
                media_pack_play_msg: [{ unit_id: vehicle.guid, effectKey: 'mount_effect', duration: 100, offset: {} }],
                dissolve_entity_msg: [{ unit_id: vehicle.guid, time: 100, isShow: false }],
            },
            before = f.state(),
            persisted = disk(),
            pending = f.store.pending.get(f.session.id),
            packets = f.call('PresentationMsgs', request)
        assert.equal(packets.length, 1)
        assert.equal(packets[0].id, 11222)
        assert.deepEqual(packets[0].audience, { kind: 'map', map: 100, sender: f.session.id })
        const echoed = protocol.decode(schema, packets[0].payload)
        assert.equal(echoed.media_pack_play_msg[0].unit_id, vehicle.guid)
        assert.equal(echoed.dissolve_entity_msg[0].unit_id, vehicle.guid)
        assert.deepEqual(f.state(), before)
        assert.equal(disk(), persisted)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const unknown = String(BigInt(vehicle.guid) + 10000n)
        assert.throws(
            () =>
                f.call('PresentationMsgs', {
                    dissolve_entity_msg: [request.dissolve_entity_msg[0], { unit_id: unknown }],
                }),
            (error) => error.code === ErrorCode.VehicleNotOwned,
        )
        assert.deepEqual(f.state(), before)
        assert.equal(disk(), persisted)
        protocol.encode = function (name, value, ...rest) {
            if (name === schema) throw Error('vehicle presentation codec')
            return encode.call(this, name, value, ...rest)
        }
        assert.throws(() => f.call('PresentationMsgs', request), /vehicle presentation codec/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.equal(disk(), persisted)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.store.transact(f.session.id, 0, (state) => {
            state.vehicles.find((entry) => entry.guid === vehicle.guid).conf_id = 0
        })
        const damaged = f.state(),
            damagedDisk = disk()
        assert.throws(
            () => f.call('PresentationMsgs', request),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), damaged)
        assert.equal(disk(), damagedDisk)
        f.store.transact(f.session.id, 0, (state) => {
            state.vehicles.find((entry) => entry.guid === vehicle.guid).conf_id = row.id
        })
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })
        const exited = f.state(),
            exitedDisk = disk()
        const delayed = f.call('PresentationMsgs', { dissolve_entity_msg: request.dissolve_entity_msg })
        assert.equal(delayed.length, 1)
        assert.equal(f.state().world.mount, '0', 'Queued visual data must not reconstruct mounted state')
        assert.deepEqual(f.state(), exited)
        assert.equal(disk(), exitedDisk)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
