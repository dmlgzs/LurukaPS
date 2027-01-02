import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { registerAIControl } from '../src/handlers/ai-control.js'

// CSProtoBattleAutoFightSync(10798) / CSProtoBattleHateListInfoChange(11139)
// are registered by the clientAIReports loop in handlers/ai-control.js.
// Battle.proto CSBattleAutoFightSync.Status: INVALID=0, START=1, STOP=2.
// HateListInfoChange: repeated HateListInfo { uuid, repeated HateInfo { uuid, value, op_time } }.
test('battle AI reports keep enum and hate-list boundaries without persistence', () => {
    const cfg = configuration(),
        protocol = new Protocol(cfg.base),
        tables = new Tables(cfg.tables)
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, request) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    try {
        call('EnterGame', { open_id: 'ai-control-current' })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const state = () => store.load(session.id).state
        const hero = state().player.heros_info.heros[0].guid
        assert.equal(Number(BigInt(hero) >> 56n), 1, 'fixture hero must be a kind-1 actor')
        const before = JSON.stringify(state())
        const logCount = store.db.prepare('SELECT count(*) AS n FROM request_log').get().n

        // 成功/边界：枚举定义的 0..2 全部接受并记录；0 是 optional 字段的默认值。
        for (const status of [0, 1, 2]) {
            assert.deepEqual(call('BattleAutoFightSync', { status }), [])
            assert.equal(session.aiControl.autoFight, status)
        }
        // 非法：枚举外由 proto 校验拒绝（编码层），缺字段由 handler 拒绝。
        for (const status of [-1, 3, 4]) {
            assert.throws(() => call('BattleAutoFightSync', { status }), /enum value expected/)
        }
        assert.throws(() => call('BattleAutoFightSync', { status: 1.5 }), /enum value expected/)
        assert.throws(() => call('BattleAutoFightSync', {}), /auto-fight/)
        assert.equal(session.aiControl.autoFight, 2)

        // 成功：真实英雄 uuid 的仇恨表写入与删除。
        assert.deepEqual(
            call('BattleHateListInfoChange', { info: [{ uuid: hero, info: [{ uuid: '7', value: 3 }] }] }),
            [],
        )
        assert.equal(session.aiControl.entries.get(hero).hate.get('7').value, 3)
        call('BattleHateListInfoChange', { info: [{ uuid: hero, info: [{ uuid: '7', value: 0 }] }] })
        assert.equal(session.aiControl.entries.get(hero).hate.size, 0)

        // 非法：目标 0 不是实体；整批不落地。
        assert.throws(
            () => call('BattleHateListInfoChange', { info: [{ uuid: hero, info: [{ uuid: '0', value: 1 }] }] }),
            /hatred target/,
        )
        assert.throws(
            () =>
                call('BattleHateListInfoChange', {
                    info: [{ uuid: hero, info: new Array(129).fill({ uuid: '1', value: 1 }) }],
                }),
            /Too many AI values/,
        )
        assert.throws(
            () =>
                call('BattleHateListInfoChange', {
                    info: new Array(129).fill({ uuid: hero, info: [{ uuid: '1', value: 1 }] }),
                }),
            /Too many AI reporters/,
        )
        // 未知上报者（kind-3 但不在当前战斗实体里）明确拒绝。
        assert.throws(
            () =>
                call('BattleHateListInfoChange', {
                    info: [{ uuid: '216172782118283809', info: [{ uuid: '1', value: 1 }] }],
                }),
            /Unknown AI reporter/,
        )
        assert.equal(session.aiControl.entries.get(hero).hate.size, 0)

        // 边界：每个实体最多保留 64 个目标（最旧被淘汰）。
        assert.deepEqual(
            call('BattleHateListInfoChange', {
                info: [
                    {
                        uuid: hero,
                        info: Array.from({ length: 65 }, (_, index) => ({ uuid: String(index + 1), value: 1 })),
                    },
                ],
            }),
            [],
        )
        assert.equal(session.aiControl.entries.get(hero).hate.size, 64)
        assert.equal(session.aiControl.entries.get(hero).hate.has('1'), false)

        // 连接内存缓存不写 SQLite（玩家状态与请求日志都不变）。
        store.flushPending()
        assert.equal(JSON.stringify(state()), before)
        assert.equal(store.db.prepare('SELECT count(*) AS n FROM request_log').get().n, logCount)
    } finally {
        store.close()
    }
})

test('auto-fight handler rejects status outside the client enum', () => {
    const handlers = new Map()
    registerAIControl((name, fn) => handlers.set(name, fn))
    const context = { state: { world: { map_id: 100 } } }
    const autoFight = handlers.get('BattleAutoFightSync')
    assert.equal(typeof autoFight, 'function')
    assert.equal(autoFight(context, { status: 2 }).autoFight, 2)
    // Battle.proto 只有 INVALID=0 / START=1 / STOP=2；3 不属于该枚举。
    assert.throws(() => autoFight(context, { status: 3 }), /auto-fight/)
    assert.throws(() => autoFight(context, { status: -1 }), /auto-fight/)
})
