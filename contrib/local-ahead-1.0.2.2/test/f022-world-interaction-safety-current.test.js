// F022 世界交互点失效安全性探测。
// 由 `_工具\蓝色星原_世界.py` 的「交互点」检查通过 node --test 执行并按 TAP 名聚合成闸门行。
// 标签：[多阶段] 未到最终阶段不得失效、[反向] 真正完成的对象仍按原规则处理。
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import * as worldObjects from '../src/handlers/world-objects.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base)

// 100:400518：worldmap_100 / spawner 11090 / resource 650170。
// world_breakable_overwrite 650170 = allStep 3、AllBloodList 2400_1600_800。
const MAP = 100,
    OBJECT = 400518

const repair = (state) => {
    assert.equal(
        typeof worldObjects.repairWorldInteractionCompletions,
        'function',
        '缺少一次性交互完成的登录修复函数',
    )
    return worldObjects.repairWorldInteractionCompletions(tables, state)
}

const row = tables.find(`worldmap_${MAP}`, OBJECT)
assert(row, '当前客户端必须存在探测对象 100:400518')
const pos = Object.fromEntries(
    String(row.position)
        .split('|')
        .map((v, i) => [['x', 'y', 'z'][i], Math.round(Number(v) * 100)]),
)

function fixture(name) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, request = {}, target = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, { id: e.id, seq: seq++, payload: protocol.encode(e.req, request) })
    }
    call('EnterGame', { open_id: 'f022-world-' + name })
    const state = () => store.load(session.id).state
    const edit = (fn) => store.transact(session.id, 0, fn)
    const relogin = () => call('EnterGame', { open_id: 'f022-world-' + name }, {})
    edit((s) => {
        s.world.map_id = MAP
        s.world.pos = { ...pos }
        s.worldObjects ??= {}
        delete s.worldObjects[`${MAP}:${OBJECT}`]
    })
    const hit = ({ step, hp, complete, stage = false }) => ({
        objs: [
            {
                obj: {
                    obj_id: OBJECT,
                    complete,
                    state_data: { step, complete: stage, cur_hp: hp, children: [] },
                },
                pos,
                interact_id: 67,
                interact_type: 0,
                tool_type: 0,
                tool_cfg_id: 0,
                element_id: 0,
                drop_type: 0,
            },
        ],
    })
    const record = () => state().worldObjects?.[`${MAP}:${OBJECT}`]
    return { store, call, state, edit, relogin, hit, record }
}

test('[多阶段] 三阶段采集对象在最终阶段前不得失效', () => {
    const f = fixture('stages')
    try {
        f.call('WorldObjInteract', f.hit({ step: 1, hp: 1600, complete: false }))
        f.call('WorldObjInteract', f.hit({ step: 2, hp: 800, complete: false }))
        const before = f.record()
        assert.equal(before.complete, false, '第二阶段后对象不得完成')
        assert.notEqual(before.active, false, '第二阶段后对象必须保持激活')
        // 客户端在最后一击前就上报 WorldObj.complete=true（存档奖励轨迹实测）；
        // cur_hp=800 仍是客户端多阶段证据，不得据此失效。
        f.call('WorldObjInteract', f.hit({ step: 2, hp: 800, complete: true }))
        const record = f.record()
        assert.notEqual(record.complete, true, '还有剩余阶段时不得置 complete=true')
        assert.notEqual(record.active, false, '还有剩余阶段时不得置 active=false')
        assert.notEqual(record.claims?.complete, true, '还有剩余阶段时不得写完成收据')
    } finally {
        f.store.close()
    }
})

test('[多阶段] 最终完成上报省略 cur_hp 时仍按存档剩余 HP 判定', () => {
    const f = fixture('stages-merged')
    try {
        f.call('WorldObjInteract', f.hit({ step: 1, hp: 1600, complete: false }))
        f.call('WorldObjInteract', f.hit({ step: 2, hp: 800, complete: false }))
        const request = f.hit({ step: 2, hp: undefined, complete: true })
        delete request.objs[0].obj.state_data.cur_hp
        f.call('WorldObjInteract', request)
        const record = f.record()
        assert.equal(record.state_data?.cur_hp, 800, '存档里的剩余 HP 不得被省略字段覆盖')
        assert.notEqual(record.active, false, '仍有剩余阶段时不得失效')
        assert.notEqual(record.claims?.complete, true, '仍有剩余阶段时不得写完成收据')
    } finally {
        f.store.close()
    }
})

test('[多阶段] 最终阶段才失效且不丢已发奖励收据', () => {
    const f = fixture('final')
    try {
        f.call('WorldObjInteract', f.hit({ step: 1, hp: 1600, complete: false }))
        f.call('WorldObjInteract', f.hit({ step: 2, hp: 800, complete: false }))
        f.call('WorldObjInteract', f.hit({ step: 2, hp: 800, complete: true }))
        const claims = { ...(f.record().claims ?? {}) }
        f.call('WorldObjInteract', f.hit({ step: 3, hp: 0, complete: true }))
        const record = f.record()
        assert.equal(record.complete, true, '最终阶段必须完成')
        assert.equal(record.active, false, '最终阶段完成后一次性对象必须失效')
        assert.equal(record.claims?.complete, true, '最终完成收据必须持久化')
        for (const [key, value] of Object.entries(claims))
            assert.deepEqual(record.claims?.[key], value, '已发奖励收据不得丢失：' + key)
    } finally {
        f.store.close()
    }
})

test('[多阶段] 登录修复不把未到最终阶段的对象补成完成', () => {
    const f = fixture('repair-stage')
    try {
        f.edit((s) => {
            s.worldObjects[`${MAP}:${OBJECT}`] = {
                obj_id: OBJECT,
                active: true,
                complete: false,
                state_data: { step: 2, complete: true, cur_hp: 800 },
                claims: { 'step:1': true, 'step:2': true },
                time: 1,
            }
        })
        f.relogin()
        const record = f.record()
        assert.equal(record.complete, false, '未到最终阶段不得被登录修复补成完成')
        assert.notEqual(record.active, false, '未到最终阶段不得被登录修复失效')
    } finally {
        f.store.close()
    }
})

test('[反向] 已到最终阶段的记录不被登录修复重新激活', () => {
    const f = fixture('repair-final')
    try {
        f.edit((s) => {
            s.worldObjects[`${MAP}:${OBJECT}`] = {
                obj_id: OBJECT,
                active: false,
                complete: true,
                state_data: { step: 3, complete: true, cur_hp: 0 },
                claims: { 'step:1': true, 'step:2': true, 'step:3': true, complete: true },
                time: 1,
            }
        })
        f.relogin()
        const record = f.record()
        assert.equal(record.complete, true)
        assert.equal(record.active, false, '真正完成的一次性对象必须保持失效')
        assert.equal(record.claims?.complete, true)
    } finally {
        f.store.close()
    }
})

test('[多阶段] 存档修复只恢复未到最终阶段的失效记录并保留奖励收据', () => {
    const f = fixture('save-repair')
    try {
        const claims = { 'step:1': true, 'step:2': true, finalDrop_v2: true, complete: true, material_count_v1: true }
        const state = structuredClone(f.state())
        state.worldObjects[`${MAP}:${OBJECT}`] = {
            obj_id: OBJECT,
            active: false,
            complete: true,
            state_data: { step: 2, complete: false, cur_hp: 800 },
            claims: { ...claims },
            time: 1,
        }
        assert.equal(typeof worldObjects.repairWorldInteractionInvalidations, 'function',
            '缺少多阶段失效存档修复函数')
        const restored = worldObjects.repairWorldInteractionInvalidations(tables, state)
        assert.equal(restored.length, 1, '未到最终阶段的失效记录必须被恢复')
        const record = state.worldObjects[`${MAP}:${OBJECT}`]
        assert.equal(record.active, true, '恢复后必须可交互')
        assert.equal(record.complete, false, '恢复后不得再标记完成')
        assert.deepEqual(record.claims, claims, '已获得奖励收据不得删除')
        // 反向：真正走到最终阶段的记录不得被恢复。
        state.worldObjects[`${MAP}:${OBJECT}`] = {
            obj_id: OBJECT,
            active: false,
            complete: true,
            state_data: { step: 3, complete: true, cur_hp: 0 },
            claims: { ...claims },
            time: 1,
        }
        assert.equal(worldObjects.repairWorldInteractionInvalidations(tables, state).length, 0,
            '最终阶段记录不得被恢复')
        assert.equal(state.worldObjects[`${MAP}:${OBJECT}`].active, false)
    } finally {
        f.store.close()
    }
})
