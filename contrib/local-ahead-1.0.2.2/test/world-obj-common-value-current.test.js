import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'

// CSProtoWorldObjCommonValueListSync(11058) 由 handlers/ai-control.js 的
// clientAIReports 循环 `on(name.slice(7), …)` 注册（静态正则看不到，见 F057）。
// WorldMap.proto:
//   WorldObjCommonValueListSync { repeated WorldObjCommonValueSync objs }
//   WorldObjCommonValueSync { uint64 uuid; repeated WorldSyncCommonValue value }
//   WorldSyncCommonValue { uint32 key; Value value }
//   WorldSyncCommonValue.Value { sint32 intValue; float floatValue; bool boolValue }
// 该请求只把客户端 AI 数值合并进连接内存缓存（不写 SQLite、不回显）。
test('world object common value sync merges connection memory with bounded maps', () => {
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
        call('EnterGame', { open_id: 'world-common-value-current' })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const state = () => store.load(session.id).state
        const hero = state().player.heros_info.heros[0].guid
        assert.equal(Number(BigInt(hero) >> 56n), 1, 'fixture hero must be a kind-1 actor')
        const common = () => session.aiControl.entries.get(hero).common
        const before = JSON.stringify(state())
        const logCount = store.db.prepare('SELECT count(*) AS n FROM request_log').get().n

        // 成功：真实字段 objs → uuid + key/value 合并进连接内缓存，无回显包。
        assert.deepEqual(
            call('WorldObjCommonValueListSync', {
                objs: [
                    {
                        uuid: hero,
                        value: [
                            { key: 1, value: { floatValue: 1.5 } },
                            { key: 2, value: { intValue: -3 } },
                        ],
                    },
                ],
            }),
            [],
        )
        assert.equal(common().get(1).value.floatValue, 1.5)
        assert.equal(common().get(2).value.intValue, -3)
        // 同一个 key 再次上报覆盖旧值（Map 语义），不重复累积。
        call('WorldObjCommonValueListSync', { objs: [{ uuid: hero, value: [{ key: 1, value: { floatValue: 2.5 } }] }] })
        assert.equal(common().get(1).value.floatValue, 2.5)
        assert.equal(common().size, 2)

        // 边界：单行 128 个值接受，129 个拒绝。
        const values = (n) => Array.from({ length: n }, (_, index) => ({ key: index, value: { floatValue: index } }))
        assert.deepEqual(call('WorldObjCommonValueListSync', { objs: [{ uuid: hero, value: values(128) }] }), [])
        assert.equal(common().size, 128)
        assert.throws(
            () => call('WorldObjCommonValueListSync', { objs: [{ uuid: hero, value: values(129) }] }),
            /Too many AI values/,
        )
        // 边界：每个实体最多保留 128 个值，最旧的被淘汰。
        call('WorldObjCommonValueListSync', { objs: [{ uuid: hero, value: [{ key: 999, value: { floatValue: 0 } }] }] })
        assert.equal(common().size, 128)
        assert.equal(common().has(0), false)
        assert.equal(common().has(999), true)
        // 边界：一次 128 个上报者接受，129 个拒绝。
        assert.deepEqual(
            call('WorldObjCommonValueListSync', { objs: Array.from({ length: 128 }, () => ({ uuid: hero, value: [] })) }),
            [],
        )
        assert.throws(
            () => call('WorldObjCommonValueListSync', { objs: Array.from({ length: 129 }, () => ({ uuid: hero, value: [] })) }),
            /Too many AI reporters/,
        )

        // 非法：未拥有的 kind-1 实体 / 缺 value 对象 / 非有限浮点，整批不落地。
        const keys = JSON.stringify([...common().keys()])
        assert.throws(
            () => call('WorldObjCommonValueListSync', { objs: [{ uuid: '72057594037927937', value: [] }] }),
            /Hero not owned/,
        )
        assert.throws(
            () => call('WorldObjCommonValueListSync', { objs: [{ uuid: hero, value: [{ key: 1 }] }] }),
            /Invalid AI common value/,
        )
        assert.throws(
            () =>
                call('WorldObjCommonValueListSync', {
                    objs: [{ uuid: hero, value: [{ key: 1, value: { floatValue: Number.NaN } }] }],
                }),
            /Invalid AI common value/,
        )
        assert.equal(JSON.stringify([...common().keys()]), keys)

        // 连接内存缓存不写 SQLite（玩家状态与请求日志都不变）。
        store.flushPending()
        assert.equal(JSON.stringify(state()), before)
        assert.equal(store.db.prepare('SELECT count(*) AS n FROM request_log').get().n, logCount)
    } finally {
        store.close()
    }
})
