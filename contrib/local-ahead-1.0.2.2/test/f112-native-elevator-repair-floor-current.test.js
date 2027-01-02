import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { worldElevatorFloors } from '../src/world-elevators.js'
import { repairSavedWorldRepairs } from '../src/world-repairs.js'
import { upgradeInventory } from '../src/inventory.js'
import { ErrorCode } from '../src/error-codes.js'

// F112/P3：普通升降机（world_spawner.objectType = 19 = WOT_Elevator, WorldMap.proto:177）。
// 客户端证据：ElevatorConst.C_EXPAND_PARAM_ELEVATOR_FLOOR_PREFIX = "elevator_floor_"；
// WorldItemElevatorBehavior 用 m_LastRepairedStep / TryGetRepairedFloorStep / GetPositionForStep
// 把「是否修复」和「当前楼层」放在同一个 WorldObj 的 step 上。因此修复回执重放
// （handler 重试、登录迁移）不能把已经运行的电梯重置回 1 层。

const ELEVATOR = 2610014
const REPAIR = 10118
const request = { obj_id: ELEVATOR, floor: 2 }

function fixture(name = 'f112-native-elevator') {
    const f = petModelFixture(name),
        location = new WorldObjectCatalog(f.tables).object(100, ELEVATOR)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = f.tables
            .get('task')
            .filter((row) => row.type === 1)
            .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        s.world.map_id = 100
        s.world.point_id = 10051
        s.world.area_id = 100003
        s.world.pos = location.pos
        s.player.sbag_infos.items = [
            { itemid: 300000, itemnum: 20 },
            { itemid: 301000, itemnum: 20 },
        ]
        upgradeInventory(s)
    })
    const call = (name, body, who) =>
        f.call(name, body, who).map((packet) => ({
            ...packet,
            data: f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        }))
    return { ...f, call, location }
}

test('elevator floors come from current expandParams and malformed entries fail closed', () => {
    const f = fixture('f112-native-elevator-floors')
    try {
        const { row, spawner } = f.location
        assert.equal(spawner.objectType, 19)
        assert.deepEqual(worldElevatorFloors(row, spawner), [1, 2], 'floor 0 is the damaged position')
        for (const expandParams of [
            '',
            'elevator_floor_2#1,2,3|elevator_floor_2#4,5,6',
            'elevator_floor_2#1,NaN,3',
            'elevator_floor_2#1,,3',
            'elevator_floor_2#1,2',
            'elevator_floor_bad#1,2,3',
            'elevator_floor_2#1,2,3#extra',
        ])
            assert.deepEqual(worldElevatorFloors({ ...row, expandParams }, spawner), [], expandParams)
        assert.equal(worldElevatorFloors(row, { ...spawner, objectType: 81 }), null, 'non-elevators keep old handling')
    } finally {
        f.store.close()
    }
})

test('repaired elevator accepts only configured floors, syncs before 9138 and keeps its traveled floor', () => {
    const f = fixture()
    try {
        assert.throws(
            () => f.call('WorldMapTakeElevator', request),
            (error) => error.code === ErrorCode.InvalidArgument,
            'an unrepaired elevator cannot move',
        )
        f.call('WorldCommonRepair', { obj_id: ELEVATOR, repair_id: REPAIR })
        const repaired = f.state()
        assert.equal(repaired.worldObjects['100:' + ELEVATOR].claims.repair.id, REPAIR)
        for (const floor of [0, 3, 0xffff]) {
            const before = f.state()
            assert.throws(
                () => f.call('WorldMapTakeElevator', { obj_id: ELEVATOR, floor }),
                (error) => error.code === ErrorCode.InvalidArgument,
                'floor ' + floor,
            )
            assert.deepEqual(f.state(), before)
        }
        const packets = f.call('WorldMapTakeElevator', request),
            sync = packets.find((packet) => packet.id === 9103),
            reply = packets.find((packet) => packet.id === 9138)
        assert(sync && reply)
        assert(packets.indexOf(sync) < packets.indexOf(reply))
        assert.equal(reply.data.obj.obj_id, ELEVATOR)
        assert.equal(reply.data.obj.state_data.step, 2)
        assert.equal(sync.data.map_info.objs.find((obj) => obj.obj_id === ELEVATOR).state_data.step, 2)
        assert.equal(f.state().worldObjects['100:' + ELEVATOR].state_data.step, 2)
        assert(!f.call('WorldMapTakeElevator', request).some((packet) => packet.id === 9103), 'repeat is idempotent')
        const stock = () => f.state().player.sbag_infos.items.map((item) => item.itemnum)
        const beforeRetry = stock()
        const retried = f.call('WorldCommonRepair', { obj_id: ELEVATOR, repair_id: REPAIR }).find((p) => p.id === 9139)
        assert.equal(retried.data.obj.state_data.step, 2, 'repair receipt replay must not reset the floor')
        assert.deepEqual(retried.data.rewards.rewards, [])
        assert.deepEqual(stock(), beforeRetry)
        const reconnected = {}
        f.call('EnterGame', { open_id: f.name }, reconnected)
        const entered = f.call('EnterWorldMap', { map_id: 100 }, reconnected),
            snapshot = entered.find((packet) => packet.id === 9103).data.map_info.objs.find((obj) => obj.obj_id === ELEVATOR)
        assert.equal(snapshot.state_data.step, 2, 'login migration must keep the traveled floor')
        assert.equal(f.state().worldObjects['100:' + ELEVATOR].state_data.step, 2)
        const down = f.call('WorldMapTakeElevator', { obj_id: ELEVATOR, floor: 1 }, reconnected)
        assert.equal(down.find((packet) => packet.id === 9138).data.obj.state_data.step, 1)
    } finally {
        f.store.close()
    }
})

test('login repair migration preserves a traveled elevator floor but still normalizes non-elevators', () => {
    const f = fixture('f112-native-elevator-migration')
    try {
        const state = f.state(),
            records = (state.worldObjects = {
                ['100:' + ELEVATOR]: {
                    obj_id: ELEVATOR,
                    active: true,
                    complete: true,
                    claims: { repair: { id: REPAIR, time: 123 } },
                    state_data: { step: 2, complete: true },
                },
                '100:902630': {
                    obj_id: 902630,
                    active: true,
                    complete: true,
                    claims: { repair: { id: 10110, time: 123 } },
                    state_data: { step: 2, complete: true },
                },
            })
        repairSavedWorldRepairs(f.tables, state)
        assert.equal(records['100:' + ELEVATOR].state_data.step, 2)
        assert.equal(records['100:902630'].state_data.step, 1, 'non-elevator repair visuals keep step 1')
    } finally {
        f.store.close()
    }
})

test('an elevator without a repair recipe needs no repair receipt', () => {
    const f = fixture('f112-native-elevator-no-recipe')
    try {
        assert.equal(f.tables.get('common_world_repair').some((row) => row.cityId === 100 && row.worldmapId === 903429), false)
        const reply = f.call('WorldMapTakeElevator', { obj_id: 903429, floor: 2 }).find((packet) => packet.id === 9138)
        assert.equal(reply.data.obj.state_data.step, 2)
    } finally {
        f.store.close()
    }
})
