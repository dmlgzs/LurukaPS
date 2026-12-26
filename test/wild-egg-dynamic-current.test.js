import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'

test('admitted current dynamic egg can be picked through9133 without a fabricated static map row', async () => {
    const f = petModelFixture('wild-egg-dynamic-current'),
        objectId = 19000001,
        inactiveId = 19000002,
        nextTime = f.game.clock() + 3600,
        pos = { x: 100, y: 200, z: 300 },
        // Current receiver admits kind26 as WorldItemServerInstance (agent8).
        guid = ((26n << 56n) | BigInt(objectId)).toString(),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        ack = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        pickup = (id) => ({ objs: [{ obj: { obj_id: id, complete: true, pos, state_data: {} }, pos }] })
    try {
        const spawner = f.tables
            .get('world_spawner')
            .find(
                (s) =>
                    s.objectType === 31 &&
                    f.tables.find('world_item', s.resourceId) &&
                    !f.tables.get('pet_egg').some((e) => e.worldItemId === s.resourceId),
            )
        assert(spawner, 'current full-model fallback source must exist')
        assert(!f.tables.get('worldmap_100').some((row) => row.id === objectId))
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = pos
            // Trusted dynamic-envelope checkpoint, not an economy receipt or
            // a claim that the natural spawn scheduler has been simulated.
            s.worldObjects ??= {}
            for (const [id, active] of [
                [objectId, true],
                [inactiveId, false],
            ])
                s.worldObjects[`100:${id}`] = {
                    obj_id: id,
                    active,
                    complete: false,
                    next_time: nextTime,
                    across_day: true,
                    pos,
                    expand_data: { dynamic_obj: { spawner_id: spawner.id, expand_id: 0 } },
                }
        })
        assert.equal(
            ack(f.call('ClientQueryObjInfo', { obj_id: [objectId] }), 'ClientQueryObjInfo').data_list[0].state,
            1,
        )
        const appearance = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.equal(ack(appearance, 'TryCreateWorldObj').objs[0].guid, guid)
        const appear = appearance.find((p) => p.id === f.protocol.byName.get('SCProtoObjAppearNtf').id)
        assert.equal(decode(appear).agent_type, 8)
        const beforeEggs = f.state().petEggs?.length ?? 0,
            packets = f.call('WorldObjInteract', pickup(objectId)),
            received = ack(packets, 'WorldObjInteract').objs[0],
            result = received.rewards.rewards
        const snapshot = () => savedWorldObjectSnapshot(f.tables, f.state(), 100).find((obj) => obj.obj_id === objectId)
        for (const object of [received.obj, snapshot()]) {
            assert.equal(object.complete, true)
            assert.equal(object.active, false)
            assert.equal(object.next_time, nextTime)
            assert.equal(object.across_day, true)
            assert.equal(object.claims, undefined)
        }
        assert.equal(result.length, 1)
        const afterPickup = ack(f.call('WorldObjSearch', { search_type: 1, search_range: 1 }), 'WorldObjSearch')
        assert(!afterPickup.results.some((r) => r.obj_id === objectId || r.obj_id === inactiveId))
        assert.equal(result[0].itemtype, 14)
        assert.equal(f.state().petEggs.length, beforeEggs + 1)
        assert.equal(f.state().wildEggAcquisition.count, 1)
        const { worldItemInteractionSource } = await import('../src/world-object-aoi.js')
        assert.throws(
            () => worldItemInteractionSource(f.tables, { ...f.state(), sharedTeamRun: {} }, objectId),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.equal(f.state().worldObjects[`100:${objectId}`].claims.wild_egg_v1.basis, 'full-prefab-path')
        assert.equal(
            ack(f.call('ClientQueryObjInfo', { obj_id: [objectId] }), 'ClientQueryObjInfo').data_list[0].state,
            2,
        )
        assert.deepEqual(
            ack(f.call('WorldObjInteract', pickup(objectId)), 'WorldObjInteract').objs[0].rewards.rewards,
            [],
        )
        assert.equal(f.state().wildEggAcquisition.count, 1)
        const before = f.state()
        assert.equal(snapshot().active, false)
        assert.equal(snapshot().next_time, nextTime)
        assert.throws(
            () => f.call('WorldObjInteract', pickup(inactiveId)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), before)
        assert.throws(
            () => f.call('WorldObjInteract', pickup(19000003)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), before)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 101
        })
        const elsewhere = f.state()
        assert.throws(
            () => f.call('WorldObjInteract', pickup(objectId)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), elsewhere)
        assert.equal(f.state().wildEggAcquisition.count, 1)
    } finally {
        f.store.close()
    }
})
