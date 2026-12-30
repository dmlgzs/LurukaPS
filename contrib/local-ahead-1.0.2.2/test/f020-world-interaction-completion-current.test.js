// F020 世界交互点一次性完成持久化探测。
// 由 `_工具\蓝色星原_世界.py` 的「交互点完成」检查通过 node --test 执行并按 TAP 名聚合成闸门行。
// 标签：[一次] 一次性交互、[重复] 显式可重复、[修复] 已损坏存档、[反向] 不误报。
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

// 修复函数由 F020 落地；缺失时按 FAIL 处理，不静默跳过。
const repair = (state) => {
    assert.equal(
        typeof worldObjects.repairWorldInteractionCompletions,
        'function',
        '缺少一次性交互完成的登录修复函数',
    )
    return worldObjects.repairWorldInteractionCompletions(tables, state)
}

// 夜冥菇：worldmap_102:600006 / spawner 27012 / interact 3（对话型剧情交互，无掉落）。
const MUSHROOM = 600006,
    MUSHROOM_MAP = 102

function fixture(name) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, request = {}, target = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, { id: e.id, seq: seq++, payload: protocol.encode(e.req, request) })
    }
    call('EnterGame', { open_id: 'f020-world-' + name })
    const state = () => store.load(session.id).state
    const edit = (fn) => store.transact(session.id, 0, fn)
    const relogin = () => call('EnterGame', { open_id: 'f020-world-' + name }, {})
    const row = tables.find(`worldmap_${MUSHROOM_MAP}`, MUSHROOM)
    const pos = Object.fromEntries(
        String(row.position)
            .split('|')
            .map((v, i) => [['x', 'y', 'z'][i], Math.round(Number(v) * 100)]),
    )
    edit((s) => {
        s.world.map_id = MUSHROOM_MAP
        s.world.pos = { ...pos }
        s.worldObjects ??= {}
        delete s.worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`]
    })
    const request = (complete, stage) => ({
        objs: [
            {
                obj: { obj_id: MUSHROOM, complete, state_data: { step: stage ? 1 : 0, complete: stage }, pos },
                pos,
                interact_id: 3,
                interact_type: 0,
                tool_type: 0,
                tool_cfg_id: 0,
                element_id: 0,
                drop_type: 0,
            },
        ],
    })
    const record = (id = MUSHROOM, map = MUSHROOM_MAP) => state().worldObjects?.[`${map}:${id}`]
    return { store, game, session, call, state, edit, relogin, request, record }
}

test('[一次] 剧情交互只报告舞台完成时也必须持久化对象完成并停止重复触发', () => {
    const f = fixture('once')
    try {
        f.call('WorldObjInteract', f.request(false, true))
        const first = f.record()
        assert(first, '交互必须留下存档记录')
        assert.equal(first.complete, true, '无后续奖励阶段的剧情对象，舞台完成即对象完成')
        assert.equal(first.active, false, '一次性对象完成后必须失效')
        assert.equal(first.claims?.complete, true, '完成收据必须持久化')
        const after = structuredClone(f.state())
        f.call('WorldObjInteract', f.request(false, true))
        assert.equal(f.record().complete, true)
        assert.equal(f.record().active, false, '第二次交互不得把对象重新激活')
        assert.deepEqual(
            f.state().worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`],
            after.worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`],
            '重复交互不得改变已完成记录',
        )
    } finally {
        f.store.close()
    }
})

test('[一次] 完整完成报告后对象失效', () => {
    const f = fixture('full')
    try {
        f.call('WorldObjInteract', f.request(true, true))
        assert.equal(f.record().complete, true)
        assert.equal(f.record().active, false)
        assert.equal(f.record().claims?.complete, true)
    } finally {
        f.store.close()
    }
})

test('[重复] 世界传送点完成后保持激活（显式可重复）', () => {
    const f = fixture('point')
    try {
        const row = tables
            .get('worldmap_100')
            .find((r) => tables.find('world_spawner', r.spawnerId)?.objectType === 21)
        assert(row, '当前客户端必须存在 objectType21 的传送点')
        const pos = Object.fromEntries(
            String(row.position)
                .split('|')
                .map((v, i) => [['x', 'y', 'z'][i], Math.round(Number(v) * 100)]),
        )
        f.edit((s) => {
            s.world.map_id = 100
            s.world.pos = { ...pos }
            s.world.points = [10001]
            s.tasks = [{ task_id: 106010, finish_nodes: [185], nodes: [] }]
            s.player.basic_info.lv = 15
            s.worldObjects ??= {}
            delete s.worldObjects[`100:${row.id}`]
        })
        const request = {
            objs: [
                {
                    obj: { obj_id: row.id, complete: true, state_data: {}, pos },
                    pos,
                    interact_id: tables.get('world_interact').find((x) => x.interactAction === 13).id,
                    interact_type: 0,
                    tool_type: 0,
                    tool_cfg_id: 0,
                    element_id: 0,
                    drop_type: 0,
                },
            ],
        }
        f.call('WorldObjInteract', request)
        assert.equal(f.record(row.id, 100).active, true, '传送点必须保持激活')
        f.relogin()
        assert.equal(f.record(row.id, 100).active, true, '重登后传送点仍必须激活')
    } finally {
        f.store.close()
    }
})

test('[重复] 重生门传送记录不被完成修复误伤（显式可重复）', () => {
    const f = fixture('reborn')
    try {
        const state = structuredClone(f.state())
        state.worldObjects ??= {}
        state.worldObjects['100:201170'] = {
            obj_id: 201170,
            active: true,
            complete: true,
            claims: { rebornDoor: { role: 'portal', ownerId: 1, cycle: '1', portalKey: '100:201170' } },
        }
        repair(state)
        assert.equal(state.worldObjects['100:201170'].active, true, '重生门传送对象必须保持激活')
    } finally {
        f.store.close()
    }
})

test('[修复] 已完成但仍激活的历史记录，登录后失效且不重复发奖', () => {
    const f = fixture('repair-active')
    try {
        f.edit((s) => {
            s.worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`] = {
                obj_id: MUSHROOM,
                active: true,
                complete: true,
                state_data: { step: 1, complete: true },
                time: 1,
            }
        })
        f.relogin()
        const record = f.record()
        assert.equal(record.active, false, '已完成的一次性对象必须被登录修复为失效')
        assert.equal(record.claims?.complete, true, '缺失的完成收据必须补齐')
    } finally {
        f.store.close()
    }
})

test('[修复] 舞台已完成但对象未完成的历史记录，登录后完成并失效', () => {
    const f = fixture('repair-stage')
    try {
        f.edit((s) => {
            s.worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`] = {
                obj_id: MUSHROOM,
                active: true,
                complete: false,
                state_data: { step: 1, complete: true },
                time: 1,
            }
        })
        f.relogin()
        const record = f.record()
        assert.equal(record.complete, true, '舞台完成的一次性对象必须补记为完成')
        assert.equal(record.active, false)
        assert.equal(record.claims?.complete, true)
    } finally {
        f.store.close()
    }
})

test('[反向] 未完成对象的进行中记录不被修复改动', () => {
    const f = fixture('reverse')
    try {
        f.call('WorldObjInteract', f.request(false, false))
        const before = structuredClone(f.record())
        assert(before)
        assert.notEqual(before.complete, true)
        const state = structuredClone(f.state())
        repair(state)
        assert.deepEqual(state.worldObjects[`${MUSHROOM_MAP}:${MUSHROOM}`], before)
    } finally {
        f.store.close()
    }
})
