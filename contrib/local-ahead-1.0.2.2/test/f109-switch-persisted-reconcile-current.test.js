import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileSavedVirtualStates } from '../src/handlers/world-elevator.js'

// F109：旧存档只有开关 step、没有配对目标时，登录必须按 world_virtual_state_sync
// 自愈（F084 只在「再次按开关」9138 时同步；开关已开时客户端不允许再按）。
// 客户端证据同 F084：state_data.step 是 32 位打包虚拟状态，目标由服务端 9103 下发。

const SWITCH = 3600014
const BARRIER = 3600013

function fixture({ syncRows, barrierInMap = true, extraRows = [] } = {}) {
    const rows = {
        worldmap_100: [
            { id: SWITCH, cityId: 100, position: '1|2|3', spawnerId: 8004012, blueprint: 0,
                expandParams: 'netSyncVirtualState#1|switch#graph_3600014_3600013:0', initialCompleteState: 0 },
            ...(barrierInMap ? [{ id: BARRIER, cityId: 100, position: '4|5|6', spawnerId: 8004011,
                blueprint: 0, expandParams: 'netSyncVirtualState#1|switchTarget#graph_3600014_3600013:1:0:1:On:Off',
                initialCompleteState: 0 }] : []),
            ...extraRows,
        ],
        world_virtual_state_sync: syncRows ?? [
            { id: 1000032, scene_id: 100, and_condition: '3600014#2#15', or_condition: '', result: '3600013#2#15' },
        ],
    }
    return {
        get: (name) => rows[name] ?? [],
        find: (name, id) => (rows[name] ?? []).find((row) => row.id === id),
    }
}

const saved = (step) => ({ obj_id: SWITCH, active: true, complete: false, time: 1, next_time: 0,
    state_data: { step } })
const stateOf = (worldObjects, map = 100) => ({ world: { map_id: map }, worldObjects })

test('login reconciliation repairs an old save: persisted switch step 2, barrier missing', () => {
    const state = stateOf({ [`100:${SWITCH}`]: saved(2) })
    const changed = reconcileSavedVirtualStates(fixture(), state, 1234)
    assert.equal(changed.length, 1)
    const barrier = state.worldObjects[`100:${BARRIER}`]
    assert.ok(barrier, '屏障 3600013 必须被补出来')
    assert.equal(barrier.state_data.step, 2)
    assert.equal(barrier.active, true)
    assert.equal(barrier.complete, false)
    assert.equal(barrier.time, 1234)
    assert.equal(barrier.claims, undefined, '不得伪造奖励/收据')
})

test('repeated login is idempotent: no state change and no second write', () => {
    const state = stateOf({ [`100:${SWITCH}`]: saved(2) })
    reconcileSavedVirtualStates(fixture(), state, 1234)
    const after = structuredClone(state.worldObjects)
    const changed = reconcileSavedVirtualStates(fixture(), state, 5678)
    assert.deepEqual(changed, [])
    assert.deepEqual(state.worldObjects, after)
})

test('a condition mismatch (step vs mask) does not write the target', () => {
    for (const step of [1, 3, 0]) {
        const state = stateOf({ [`100:${SWITCH}`]: saved(step) })
        assert.deepEqual(reconcileSavedVirtualStates(fixture(), state, 1234), [])
        assert.equal(state.worldObjects[`100:${BARRIER}`], undefined, `step=${step} 不得写目标`)
    }
})

test('rows from another scene do not apply on login', () => {
    const state = stateOf({ [`100:${SWITCH}`]: saved(2) }, 102)
    assert.deepEqual(reconcileSavedVirtualStates(fixture(), state, 1234), [])
    assert.equal(state.worldObjects[`100:${BARRIER}`], undefined)
    assert.equal(state.worldObjects[`102:${BARRIER}`], undefined)
})

test('a saved record whose object is not in the current map is not used as switch state', () => {
    const tables = fixture({ syncRows: [
        { id: 1, scene_id: 100, and_condition: '9999999#2#15', or_condition: '', result: '3600013#2#15' },
    ] })
    const state = stateOf({ [`100:9999999`]: saved(2) })
    assert.deepEqual(reconcileSavedVirtualStates(tables, state, 1234), [])
    assert.equal(state.worldObjects[`100:${BARRIER}`], undefined)
    // 对照：真实摆放的开关对象仍能自愈，证明上面不是恒空。
    const control = stateOf({ [`100:${SWITCH}`]: saved(2) })
    reconcileSavedVirtualStates(fixture(), control, 1234)
    assert.equal(control.worldObjects[`100:${BARRIER}`].state_data.step, 2)
})

test('an illegal result target that is not placed in the map is not invented', () => {
    const tables = fixture({ syncRows: [
        { id: 1, scene_id: 100, and_condition: '3600014#2#15', or_condition: '', result: '9999999#2#15' },
    ] })
    const state = stateOf({ [`100:${SWITCH}`]: saved(2) })
    assert.deepEqual(reconcileSavedVirtualStates(tables, state, 1234), [])
    assert.deepEqual(Object.keys(state.worldObjects), [`100:${SWITCH}`])
})

test('a target that exists as a record but is no longer placed is not resurrected', () => {
    const tables = fixture({ barrierInMap: false })
    const state = stateOf({
        [`100:${SWITCH}`]: saved(2),
        [`100:${BARRIER}`]: { obj_id: BARRIER, active: true, state_data: { step: 0 } },
    })
    // 目标记录仍在存档但 worldmap_100 已没有该对象：不写、不改旧记录。
    assert.deepEqual(reconcileSavedVirtualStates(tables, state, 1234), [])
    assert.equal(state.worldObjects[`100:${BARRIER}`].state_data.step, 0)
})

test('an existing target receipt is preserved, only the masked virtual state changes', () => {
    const claims = { complete: { id: 7, time: 1 } }
    const state = stateOf({
        [`100:${SWITCH}`]: saved(2),
        [`100:${BARRIER}`]: { obj_id: BARRIER, active: true, complete: false, time: 9,
            claims, state_data: { step: 0x1000 } },
    })
    reconcileSavedVirtualStates(fixture(), state, 1234)
    const barrier = state.worldObjects[`100:${BARRIER}`]
    assert.deepEqual(barrier.claims, claims)
    assert.equal(barrier.time, 9, '已有记录不重写 time')
    assert.equal(barrier.state_data.step, 0x1002, '只改 mask=15 的槽位，其它 controller 位保留')
})

test('or-condition rows are reconciled too', () => {
    const tables = fixture({ syncRows: [
        { id: 1, scene_id: 100, and_condition: '', or_condition: '3600014#2#15', result: '3600013#8192#61440' },
    ] })
    const state = stateOf({ [`100:${SWITCH}`]: saved(2) })
    reconcileSavedVirtualStates(tables, state, 1234)
    assert.equal(state.worldObjects[`100:${BARRIER}`].state_data.step, 0x2000)
})

test('a save without the switch record is left untouched', () => {
    const state = stateOf({})
    assert.deepEqual(reconcileSavedVirtualStates(fixture(), state, 1234), [])
    assert.deepEqual(state.worldObjects, {})
})
