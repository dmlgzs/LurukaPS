import test from 'node:test'
import assert from 'node:assert/strict'
import { registerWorldElevator } from '../src/handlers/world-elevator.js'
import { ErrorCode } from '../src/error-codes.js'
import rules from '../configs/world-elevator-rules.json' with { type: 'json' }

// F023：未收录的机关蓝图不能拿内部错误帧回给 F 交互（客户端会断线）。
// 只记录客户端上报的 step：不发奖励、不标完成；非机关对象仍按缺配置拒绝。

function fixture({ blueprint, initialCompleteState = 0 } = {}) {
    const rows = {
        worldmap_102: [{ id: 200026, cityId: 102, position: '1|2|3', spawnerId: 10,
            blueprint: 0, initialCompleteState }],
        world_spawner: [{ id: 10, blueprint: 100, type: 30, objectType: 161 }],
        world_blueprint: [{ id: 100, path: blueprint }],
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
    return { call: (request, c = context()) => handler(c, request), pushed, context }
}

test('unlisted mechanism blueprint records the client step and answers 9138 instead of an internal error', () => {
    const f = fixture({ blueprint: 'Config/World/Graph/Blueprint/ast_level_pet_puzzle_area.asset' })
    const c = f.context()
    const result = f.call({ obj_id: 200026, floor: 1 }, c)
    assert.equal(result.obj.obj_id, 200026)
    assert.equal(result.obj.state_data.step, 1)
    assert.equal(result.obj.complete, false)
    assert.equal(c.state.worldObjects['102:200026'].state_data.step, 1)
    assert.equal(f.pushed.length, 1)
    assert.equal(f.pushed[0].name, 'CSProtoWorldMapSync')
    assert.equal(f.pushed[0].value.map_info.objs[0].state_data.step, 1)
})

test('unlisted non-mechanism object still fails explicitly with the configuration error', () => {
    const f = fixture({ blueprint: 'Config/World/Graph/Blueprint/ast_common_treasure_chest.asset' })
    assert.throws(() => f.call({ obj_id: 200026, floor: 1 }), (error) => error.code === ErrorCode.GameConfig)
})

test('configured blueprint keeps strict floor validation', () => {
    const configured = rules.blueprints[0]
    const f = fixture({ blueprint: configured.path })
    assert.equal(f.call({ obj_id: 200026, floor: configured.target_steps[0] }).obj.state_data.step,
        configured.target_steps[0])
    assert.throws(() => f.call({ obj_id: 200026, floor: 0xffff }), (error) =>
        error.code === ErrorCode.InvalidArgument)
})

test('invalid object id and out-of-range floor are rejected before any state write', () => {
    const f = fixture({ blueprint: 'Config/World/Graph/Blueprint/ast_level_pet_puzzle_area.asset' })
    const c = f.context()
    assert.throws(() => f.call({ obj_id: 99999999, floor: 1 }, c))
    assert.throws(() => f.call({ obj_id: 200026, floor: -1 }, c), (error) =>
        error.code === ErrorCode.InvalidArgument)
    assert.deepEqual(c.state.worldObjects, {})
    assert.deepEqual(f.pushed, [])
})
