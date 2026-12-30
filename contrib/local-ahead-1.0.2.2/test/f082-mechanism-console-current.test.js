import test from 'node:test'
import assert from 'node:assert/strict'
import { registerWorldElevator, repairSavedElevatorVisibility } from '../src/handlers/world-elevator.js'
import { ErrorCode } from '../src/error-codes.js'

// F082：能量屏障的石柱控制台（worldmap 3600014 一类）没有 world_blueprint，
// 客户端按自己的开关图（switch#graph_）与「开启」交互驱动屏障。
// 9138 必须落库客户端上报的 state 并回 sync，不能回空载荷内部错误帧。
// 只记录开关状态：不发奖励、不标完成、不臆造屏障/宝箱对象。

function fixture({ blueprint = null, interactOps = '8001', expandParams = '',
    interactAction = 82 } = {}) {
    const rows = {
        worldmap_102: [{ id: 200026, cityId: 102, position: '1|2|3', spawnerId: 10,
            blueprint: 0, expandParams, initialCompleteState: 0 }],
        world_spawner: [{ id: 10, blueprint: blueprint ? 100 : 0, type: 90,
            objectType: 81, interactOps }],
        world_blueprint: blueprint ? [{ id: 100, path: blueprint }] : [],
        world_interact: [{ id: 8001, interactAction }],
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
    const context = () => ({
        id: 1,
        now: 1234,
        state: { world: { map_id: 102, area_id: 100004 }, worldObjects: {} },
        pushBefore: (name, value) => pushed.push({ name, value }),
    })
    return { call: (request, c = context()) => handler(c, request), pushed, context, tables }
}

test('switch console without a blueprint is acknowledged, persisted and synced', () => {
    const f = fixture({ expandParams: 'netSyncVirtualState#1|switch#graph_3600014_3600013:0' })
    const c = f.context()
    const result = f.call({ obj_id: 200026, floor: 2 }, c)
    assert.equal(result.obj.obj_id, 200026)
    assert.equal(result.obj.state_data.step, 2)
    assert.equal(result.obj.complete, false)
    assert.equal(result.obj.active, true)
    assert.equal(c.state.worldObjects['102:200026'].state_data.step, 2)
    assert.equal(f.pushed.length, 1)
    assert.equal(f.pushed[0].name, 'CSProtoWorldMapSync')
    assert.equal(f.pushed[0].value.map_info.objs[0].state_data.step, 2)
    // 屏障目标（switchTarget）不在服务端状态里被臆造：只有开关对象本身。
    assert.deepEqual(Object.keys(c.state.worldObjects), ['102:200026'])
})

test('open interaction without a switch graph is acknowledged from the client op table', () => {
    const f = fixture({ interactOps: '8001', expandParams: '' })
    const c = f.context()
    const result = f.call({ obj_id: 200026, floor: 2 }, c)
    assert.equal(result.obj.state_data.step, 2)
    assert.equal(c.state.worldObjects['102:200026'].state_data.step, 2)
})

test('repeated activation is idempotent: same state, no duplicate sync', () => {
    const f = fixture({ expandParams: 'switch#graph_3600014_3600013:0' })
    const c = f.context()
    f.call({ obj_id: 200026, floor: 2 }, c)
    const saved = structuredClone(c.state.worldObjects['102:200026'])
    f.call({ obj_id: 200026, floor: 2 }, c)
    assert.deepEqual(c.state.worldObjects['102:200026'], saved)
    assert.equal(f.pushed.length, 1)
})

test('out-of-range floor is rejected without a state write', () => {
    const f = fixture({ expandParams: 'switch#graph_3600014_3600013:0' })
    const c = f.context()
    for (const floor of [-1, 0x10000, 1.5]) {
        assert.throws(() => f.call({ obj_id: 200026, floor }, c), (error) =>
            error.code === ErrorCode.InvalidArgument)
    }
    assert.deepEqual(c.state.worldObjects, {})
    assert.deepEqual(f.pushed, [])
})

test('non-mechanism object without a blueprint still fails explicitly with the configuration error', () => {
    const f = fixture({ interactOps: '90', expandParams: '', interactAction: 76 })
    assert.throws(() => f.call({ obj_id: 200026, floor: 1 }), (error) =>
        error.code === ErrorCode.GameConfig)
})

test('unknown object id is rejected before any state write', () => {
    const f = fixture({ expandParams: 'switch#graph_3600014_3600013:0' })
    const c = f.context()
    assert.throws(() => f.call({ obj_id: 99999999, floor: 2 }, c))
    assert.deepEqual(c.state.worldObjects, {})
    assert.deepEqual(f.pushed, [])
})

test('sparse saved switch records are repaired on login, unrelated records are not', () => {
    const f = fixture({ expandParams: 'switch#graph_3600014_3600013:0' })
    const state = {
        worldObjects: {
            '102:200026': { obj_id: 200026, state_data: { step: 2 } },
            '102:200027': { obj_id: 200027, state_data: { step: 2 } },
        },
    }
    repairSavedElevatorVisibility(f.tables, state)
    assert.equal(state.worldObjects['102:200026'].active, true)
    assert.equal(state.worldObjects['102:200027'].active, undefined)
})

test('persisted step satisfies the client virtual-state sync condition for the barrier', () => {
    // 客户端 world_virtual_state_sync（1000032）：and 3600014#2#15 → result 3600013#2#15。
    // 服务端只落开关 state；条件匹配证明客户端图能拿到它需要的 state 去关闭屏障。
    const f = fixture({ expandParams: 'switch#graph_3600014_3600013:0' })
    const c = f.context()
    f.call({ obj_id: 200026, floor: 2 }, c)
    const [obj, want, mask] = '200026#2#15'.split('#').map(Number)
    const record = c.state.worldObjects[`102:${obj}`]
    assert.equal((record.state_data.step & mask), want)
})
