import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { worldVirtualStateRule } from '../src/world-virtual-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('current blueprint-free switch and door persist packed state through9138 without collecting a chest', () => {
    const f = petModelFixture('current-virtual-state-switch'),
        call = (request) =>
            f.call('WorldMapTakeElevator', request).map((packet) => ({
                ...packet,
                data: f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
            })),
        key = '100:3600014'
    try {
        const row = f.tables.find('worldmap_100', 3600014),
            spawner = f.tables.find('world_spawner', row.spawnerId)
        assert.equal(row.blueprint, 0)
        assert.equal(spawner.blueprint, 0)
        assert.match(row.expandParams, /switch#graph_3600014_3600013:0/)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.taskRecords = f.tables
                .get('task')
                .filter((task) => task.type === 1)
                .map((task) => ({ task_id: task.id, count: 1, time: 1 }))
            s.world.map_id = 100
            s.worldObjects = {
                [key]: {
                    obj_id: row.id,
                    complete: false,
                    state_data: { step: 1, children: [{ step: 3 }] },
                    claims: { retained: true },
                },
            }
        })
        // Settle the independent post-tutorial system/home projections once.
        // Their legitimate first-open writes are not mechanism rewards.
        f.call('EnterGame', { open_id: f.name }, {})
        const player = structuredClone(f.state().player),
            world = structuredClone(f.state().world),
            packets = call({ obj_id: row.id, floor: 2 }),
            sync = packets.find((p) => p.id === 9103),
            reply = packets.find((p) => p.id === 9138)
        assert(sync && reply)
        assert(packets.indexOf(sync) < packets.indexOf(reply))
        assert.equal(reply.data.obj.state_data.step, 2)
        assert.equal(reply.data.obj.active, true)
        assert.equal(reply.data.obj.complete, false)
        assert.equal(sync.data.map_info.objs[0].state_data.step, 2)
        assert.deepEqual(f.state().worldObjects[key].state_data.children, [{ step: 3 }])
        assert.deepEqual(f.state().worldObjects[key].claims, { retained: true })
        assert(!Object.hasOwn(reply.data.obj, 'claims'))
        const saved = structuredClone(f.state())
        assert(!call({ obj_id: row.id, floor: 2 }).some((p) => p.id === 9103))
        assert.deepEqual(f.state(), saved)
        assert.throws(
            () => call({ obj_id: row.id, floor: 3 }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => call({ obj_id: row.id, floor: 0x12 }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), saved, 'unknown states/controllers must roll back')
        const door = call({ obj_id: 3600013, floor: 2 }).find((p) => p.id === 9138)
        assert.equal(door.data.obj.active, true)
        assert.equal(door.data.obj.state_data.step, 2)
        assert.equal(door.data.obj.complete, false)
        assert.deepEqual(f.state().player, player, 'mechanism sync cannot grant rewards')
        assert.deepEqual(f.state().world, world, 'packed state cannot move the player')
        const objects = structuredClone(f.state().worldObjects)
        f.call('EnterGame', { open_id: f.name }, {})
        for (const objectKey of [key, '100:3600013'])
            assert.deepEqual(f.state().worldObjects[objectKey], objects[objectKey])

        f.store.transact(f.session.id, 0, (state) => {
            delete state.worldObjects[key].active
            state.worldObjects['100:3600013'].active = false
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.state().worldObjects[key].active, undefined, 'login does not migrate sparse historical data')
        assert.equal(f.state().worldObjects['100:3600013'].active, false)
        const acknowledged = call({ obj_id: row.id, floor: 2 }).find((p) => p.id === 9138)
        assert.equal(acknowledged.data.obj.active, true, 'the current interaction still saves complete state')
        assert.equal(acknowledged.data.obj.state_data.step, 2)
    } finally {
        f.store.close()
    }
})

test('virtual-state capability needs the live table opt-in and a supported prefab', () => {
    const row = { expandParams: 'netSyncVirtualState#1' },
        spawner = { resourceId: 1 },
        tables = { find: () => ({ useVirtualState: 1, resPath: 'unimplemented.prefab,,' }) }
    assert.equal(worldVirtualStateRule(tables, { expandParams: '' }, spawner), null)
    assert.throws(
        () => worldVirtualStateRule(tables, row, spawner),
        (e) => e.code === ErrorCode.FunctionClosed,
    )
    assert.throws(
        () => worldVirtualStateRule(tables, { expandParams: 'netSyncVirtualState#broken' }, spawner),
        (e) => e.code === ErrorCode.GameConfig,
    )
})
