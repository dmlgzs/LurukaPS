// F020 捕捉事务原子性 / 中断恢复探测。
// 由 `_工具\蓝色星原_奇波.py` 的「捕捉事务」检查通过 node --test 执行并按 TAP 名聚合成闸门行。
// 每个测试名带标签：[注入] 故障注入、[断线] 中断重登、[修复] 已损坏存档修复、[反向] 合法事务不误报。
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { enemyDefinition } from '../src/enemy-state.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    p = new Protocol(cfg.base),
    target = ((4n << 56n) | 102056n).toString(),
    cardId = 1000001

function fixture(openId) {
    const store = new Store(':memory:'),
        game = new Game(p, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, r = {}, targetSession = session) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(targetSession, { id: e.id, seq: seq++, payload: p.encode(e.req, r) })
    }
    call('EnterGame', { open_id: openId })
    const graph = new TaskGraphs(tables).get(106002)
    store.transact(session.id, 0, (s) => {
        s.world.map_id = 102
        s.world.point_id = 102001
        s.world.pos = { x: 46518, y: 10453, z: 34710 }
        s.tasks = [
            {
                task_id: 106002,
                nodes: [{ ...makeNode(graph, 56, s), client_before: true }],
                finish_nodes: [1],
                reward_nodes: [],
            },
        ]
        s.taskRecords = [{ task_id: 106001, count: 1, time: 1 }]
        s.player.sbag_infos.items = [{ itemid: cardId, itemnum: 8, itemtype: 3, guid: '600001' }]
    })
    const state = () => store.load(session.id).state
    const relogin = () => {
        const other = {}
        call('EnterGame', { open_id: openId }, other)
    }
    const reserve = (label) =>
        p.decode(
            p.byId.get(11223).rsp,
            call('CatchPetCard', { is_create: true, item_id: cardId, client_param: label }).find((x) => x.id === 11223)
                .payload,
        ).catch_key
    const catchPet = (key) =>
        p.decode(
            p.byId.get(10714).rsp,
            call('CatchPet', { tar_id: target, item_id: cardId, catch_key: key, day_weather: 2 }).find(
                (x) => x.id === 10714,
            ).payload,
        )
    const bagCount = () => state().player.sbag_infos.items.find((i) => i.itemid === cardId)?.itemnum ?? 0
    return { store, game, session, call, state, relogin, reserve, catchPet, bagCount, graph }
}

test('[注入] 概率查询响应编码失败不预留卡、不改存档', () => {
    const f = fixture('f020-inject-probability')
    try {
        const before = structuredClone(f.state()),
            encode = p.encode
        p.encode = function (type, ...args) {
            if (type === p.byName.get('CSProtoKiboCatchProbability').rsp) throw Error('probability-encode')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('KiboCatchProbability', { cardId, objId: target }), /probability-encode/)
        } finally {
            p.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.equal(Object.keys(f.state().petCatchCards ?? {}).length, 0)
    } finally {
        f.store.close()
    }
})

test('[注入] 捕捉结算响应编码失败不退役奇波、不扣卡、不写成功收据', () => {
    const f = fixture('f020-inject-settle')
    try {
        const key = f.reserve('inject'),
            before = structuredClone(f.state()),
            encode = p.encode
        p.encode = function (type, ...args) {
            if (type === p.byName.get('CSProtoCatchPet').rsp) throw Error('catch-encode')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.catchPet(key), /catch-encode/)
        } finally {
            p.encode = encode
        }
        assert.deepEqual(f.state(), before, '失败的结算必须整笔回滚')
        const state = f.state()
        assert.equal(state.petCatchCards[key].state, 'reserved')
        assert.notEqual(state.combat?.entities?.[target]?.captured, true, '奇波不得被退役')
        assert.equal(state.petCaptureResults?.[target], undefined)
    } finally {
        f.store.close()
    }
})

test('[断线] reserved 卡未结算，重登退款且奇波未被退役', () => {
    const f = fixture('f020-disconnect-reserved')
    try {
        const key = f.reserve('disconnect'),
            hp = f.state().combat?.entities?.[target]?.hp
        f.relogin()
        const state = f.state()
        assert.equal(state.petCatchCards[key].state, 'refunded', '重登必须退款未结算的 reserved 卡')
        assert.notEqual(state.combat?.entities?.[target]?.captured, true)
        assert.equal(state.combat?.entities?.[target]?.hp, hp)
        assert.equal(state.petCaptureResults?.[target], undefined)
    } finally {
        f.store.close()
    }
})

test('[断线] 捕捉阶段1已记录但未获得奇波，重登回退任务进度并保留可抓目标', () => {
    const f = fixture('f020-disconnect-stage1')
    try {
        const condition =
            f.graph.nodes.get(56).__type_TaskConditionNodeData.conditionList[0].__type_TaskConditionBaseData
                .__type_TaskCondFractalPetCatchData
        f.call('ClientBehaviourRecord', {
            key: 2526,
            args: [106002, condition.enemyData.createNpcId, condition.uniKey, 1],
        })
        assert.equal(f.state().tasks[0].nodes[0].node_values[0], 1)
        f.relogin()
        const state = f.state()
        assert.equal(
            state.tasks[0].nodes[0].node_values[0],
            0,
            '没有获得奇波时，stage1 进度不得保留',
        )
        assert.equal(state.taskEvents?.['106002:1:56:0'], undefined, '对应的任务事件收据必须撤销')
        const info = f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 2, reason: 1 })
        assert(info.some((x) => x.id === 11031), '重登后仍必须能查询该奇波')
    } finally {
        f.store.close()
    }
})

test('[修复] 已损坏存档：奇波被标记 captured 但没有成功收据，登录恢复', () => {
    const f = fixture('f020-repair-captured')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const definition = enemyDefinition(tables, s, target)
            s.combat ??= { map_id: 102, skills: {}, bullets: {}, elements: {}, entities: {}, report_count: 0 }
            s.combat.entities[target] = {
                ...s.combat.entities[target],
                hp: 0,
                alive_state: 1,
                captured: true,
                pack_id: definition.pack_id,
            }
        })
        f.relogin()
        const entity = f.state().combat?.entities?.[target]
        assert.notEqual(entity?.captured, true, '无成功收据的 captured 标记必须清除')
        assert.equal(entity?.alive_state, 0)
        assert(entity.hp > 0, '奇波必须恢复为可战斗/可抓状态')
    } finally {
        f.store.close()
    }
})

test('[修复] 已损坏存档：used 卡无收据无奇波，登录退款', () => {
    const f = fixture('f020-repair-used-card')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            ;(s.petCatchCards ??= {})[77] = {
                item_id: cardId,
                state: 'used',
                target_id: target,
                result_guid: '999999999',
                created_at: 1,
            }
        })
        const before = f.bagCount()
        f.relogin()
        assert.equal(f.state().petCatchCards[77].state, 'refunded', '没有奇波也没有收据的 used 卡必须退款')
        assert.equal(f.bagCount(), before + 1)
    } finally {
        f.store.close()
    }
})

test('[反向] 合法成功捕捉的收据/奇波/退役保持一致，重登不回滚', () => {
    const f = fixture('f020-legal-catch')
    try {
        const key = f.reserve('legal')
        f.game.rng = () => 0
        const result = f.catchPet(key)
        assert.equal(result.success, true)
        assert(f.state().pets.some((x) => x.guid === result.guid))
        assert.equal(f.state().combat.entities[target].captured, true)
        assert.equal(f.state().petCatchCards[key].state, 'used')
        assert(f.state().petCaptureResults[target])
        f.relogin()
        assert(f.state().pets.some((x) => x.guid === result.guid), '合法奇波不得被修复逻辑删除')
        assert.equal(f.state().combat.entities[target].captured, true)
        assert.equal(f.state().petCatchCards[key].state, 'used')
    } finally {
        f.store.close()
    }
})
