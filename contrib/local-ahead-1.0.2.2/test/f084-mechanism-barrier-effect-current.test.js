import test from 'node:test'
import assert from 'node:assert/strict'
import { registerWorldElevator } from '../src/handlers/world-elevator.js'
import { ErrorCode } from '../src/error-codes.js'

// F084：石柱 3600014「开启」后能量屏障 3600013 必须真的关闭。
// 客户端证据（GameAssembly.dll）：
//   DecodeServerPackedCode 0x43C7230：state_data.step 是 32 位打包虚拟状态，
//     每 4 位一个 controller（0=无，n=stateIndex n-1）；
//   SyncVirtualStateFromServer 0x43CC1F0：m_ServerPackedCode = ObjectServerData.stateData.step；
//   ApplyServerVirtualStates 0x43C6290 → NotifySwitchGroupTargetOnServerApplied 0x43C8B60；
//   RefreshSwitchTargets 0x427FE80：全体成员 netSyncVirtualState#1 时不在本地推目标状态。
// world_virtual_state_sync 1000032：and 3600014#2#15 → result 3600013#2#15。
// 服务端只落开关 step 时屏障收不到关闭状态，所以必须同时落目标并下发。

const SWITCH = 3600014
const BARRIER = 3600013

function fixture({ syncRows, barrierInMap = true } = {}) {
    const rows = {
        worldmap_100: [
            { id: SWITCH, cityId: 100, position: '1|2|3', spawnerId: 8004012, blueprint: 0,
                expandParams: 'netSyncVirtualState#1|switch#graph_3600014_3600013:0', initialCompleteState: 0 },
            ...(barrierInMap ? [{ id: BARRIER, cityId: 100, position: '4|5|6', spawnerId: 8004011,
                blueprint: 0, expandParams: 'netSyncVirtualState#1|switchTarget#graph_3600014_3600013:1:0:1:On:Off',
                initialCompleteState: 0 }] : []),
        ],
        world_spawner: [
            { id: 8004012, objectType: 81, interactOps: '8001', blueprint: 0 },
            { id: 8004011, objectType: 81, interactOps: '1004', blueprint: 0 },
        ],
        world_interact: [{ id: 8001, interactAction: 82 }],
        world_virtual_state_sync: syncRows ?? [
            { id: 1000032, scene_id: 100, and_condition: '3600014#2#15', or_condition: '', result: '3600013#2#15' },
        ],
    }
    const tables = {
        get: (name) => rows[name] ?? [],
        find: (name, id) => (rows[name] ?? []).find((row) => row.id === id),
    }
    let handler
    registerWorldElevator((name, fn) => {
        assert.equal(name, 'WorldMapTakeElevator')
        handler = fn
    }, tables)
    const pushed = []
    const context = (worldObjects = {}) => ({
        id: 1,
        now: 1234,
        state: { world: { map_id: 100, area_id: 100004 }, worldObjects: structuredClone(worldObjects) },
        pushBefore: (name, value) => pushed.push({ name, value: structuredClone(value) }),
    })
    return { call: (request, c = context()) => handler(c, request), pushed, context }
}

const syncedObjs = (pushed) => pushed.flatMap((p) => p.value.map_info.objs)
const byId = (objs, id) => objs.find((o) => o.obj_id === id)

test('activating the pillar syncs the paired energy barrier to the virtual-state result', () => {
    const f = fixture()
    const c = f.context()
    const result = f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.equal(result.obj.obj_id, SWITCH)
    assert.equal(result.obj.state_data.step, 2)
    assert.equal(f.pushed.length, 1)
    assert.equal(f.pushed[0].name, 'CSProtoWorldMapSync')
    const objs = syncedObjs(f.pushed)
    assert.equal(byId(objs, SWITCH).state_data.step, 2)
    const barrier = byId(objs, BARRIER)
    assert.ok(barrier, '屏障 3600013 必须随同步消息下发')
    assert.equal(barrier.state_data.step, 2)
    assert.equal(barrier.active, true)
    // 存档 worldObjects 同时持久化开关与屏障。
    assert.equal(c.state.worldObjects[`100:${SWITCH}`].state_data.step, 2)
    assert.equal(c.state.worldObjects[`100:${BARRIER}`].state_data.step, 2)
})

test('repeated activation is idempotent: no duplicate barrier sync', () => {
    const f = fixture()
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    const saved = structuredClone(c.state.worldObjects)
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.deepEqual(c.state.worldObjects, saved)
    assert.equal(f.pushed.length, 1)
})

test('saved switch without a barrier record is repaired on the next interaction', () => {
    const f = fixture()
    const c = f.context({
        [`100:${SWITCH}`]: { obj_id: SWITCH, active: true, complete: false, time: 1, next_time: 0,
            state_data: { step: 2 } },
    })
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.equal(f.pushed.length, 1)
    const objs = syncedObjs(f.pushed)
    assert.equal(byId(objs, SWITCH), undefined, '开关本身没有变化，不应重复下发')
    assert.equal(byId(objs, BARRIER).state_data.step, 2)
})

test('reverse: without the virtual-state row the barrier is not closed', () => {
    const f = fixture({ syncRows: [] })
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.equal(byId(syncedObjs(f.pushed), BARRIER), undefined)
    assert.equal(c.state.worldObjects[`100:${BARRIER}`], undefined)
})

test('reverse: a wrong result state is what gets synced (checker must reject it)', () => {
    const f = fixture({ syncRows: [
        { id: 1000032, scene_id: 100, and_condition: '3600014#2#15', or_condition: '', result: '3600013#3#15' },
    ] })
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    const barrier = byId(syncedObjs(f.pushed), BARRIER)
    assert.equal(barrier.state_data.step, 3)
    assert.notEqual(barrier.state_data.step, 2)
})

test('or-condition rows and multi-slot masks are applied as packed state', () => {
    const f = fixture({ syncRows: [
        { id: 1, scene_id: 100, and_condition: '', or_condition: '3600014#2#15', result: '3600013#8192#61440' },
    ] })
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.equal(byId(syncedObjs(f.pushed), BARRIER).state_data.step, 0x2000)
})

test('the condition must match: a different floor does not touch the barrier', () => {
    const f = fixture()
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 1 }, c)
    assert.equal(byId(syncedObjs(f.pushed), BARRIER), undefined)
    assert.equal(c.state.worldObjects[`100:${BARRIER}`], undefined)
})

test('rows from another scene do not apply', () => {
    const f = fixture({ syncRows: [
        { id: 1, scene_id: 204, and_condition: '3600014#2#15', or_condition: '', result: '3600013#2#15' },
    ] })
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.equal(byId(syncedObjs(f.pushed), BARRIER), undefined)
})

test('a result target that is not placed in this map is not invented', () => {
    const f = fixture({ syncRows: [
        { id: 1, scene_id: 100, and_condition: '3600014#2#15', or_condition: '', result: '9999999#2#15' },
    ] })
    const c = f.context()
    f.call({ obj_id: SWITCH, floor: 2 }, c)
    assert.deepEqual(Object.keys(c.state.worldObjects), [`100:${SWITCH}`])
    assert.equal(syncedObjs(f.pushed).length, 1)
})

test('invalid object id is rejected before any state write', () => {
    const f = fixture()
    const c = f.context()
    assert.throws(() => f.call({ obj_id: 99999999, floor: 2 }, c))
    assert.deepEqual(c.state.worldObjects, {})
    assert.deepEqual(f.pushed, [])
})

test('out-of-range floor is rejected before any state write', () => {
    const f = fixture()
    const c = f.context()
    assert.throws(() => f.call({ obj_id: SWITCH, floor: 0x10000 }, c), (error) =>
        error.code === ErrorCode.InvalidArgument)
    assert.deepEqual(c.state.worldObjects, {})
    assert.deepEqual(f.pushed, [])
})
