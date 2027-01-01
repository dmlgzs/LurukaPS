import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
const cfg = configuration()
function fixture(name, options = {}) {
    const tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    const game = new Game(protocol, store, tables, { clock: () => 1790000000, ...options })
    let seq = 1
    const frame = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return { id: e.id, seq: seq++, payload: protocol.encode(e.req, data) }
    }
    const dispatch = (f, who = session) => {
        const e = protocol.byId.get(f.id),
            packets = game.dispatch(who, f)
        return { packets, data: protocol.decode(e.rsp, packets.find((p) => p.id === e.id).payload) }
    }
    const call = (name, data = {}, who = session) => dispatch(frame(name, data), who)
    call('EnterGame', { open_id: name })
    const state = () => store.load(session.id).state
    const pool = () => state().gacha.pools[9001].gacha_pool
    const count = (id) =>
        state()
            .player.sbag_infos.items.filter((i) => i.itemid === id)
            .reduce((n, i) => n + i.itemnum, 0)
    const claim = (item_id = 107002, pool_id = 9001) => call('GachaGetNewPlayerHero', { pool_id, item_id })
    return { tables, protocol, store, session, frame, dispatch, call, state, pool, count, claim }
}

// Default normal grants no target hero. Establish only this test's owned-copy
// premise through the real current public reward producer, not a sandbox roster.
function ownHero(f, id) {
    assert(!f.state().player.heros_info.heros.some((h) => h.conf_id === id && !h.trail))
    f.call('GMCommand', { command: Buffer.from('give 1 ' + id + ' 1').toString('base64') })
    assert(f.state().player.heros_info.heros.some((h) => h.conf_id === id && !h.trail))
    assert.equal(f.state().heroAcquisitionCounts[id], 1)
}

test('9704 fills the last obtainable grade then converts overflow in one multi-selection without spending owned shards', () => {
    const f = fixture('self-choice-grade-overflow')
    try {
        const heroId = 107002
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(f.tables, s, [
                { itemtype: 1, itemid: heroId, itemnum: 1 },
                { itemtype: 3, itemid: 1100015, itemnum: 4 },
            ])
            s.player.heros_info.heros.find((h) => h.conf_id === heroId && !h.trail).hero_grade = 1
            s.gacha.pools[9001].gacha_pool.pool_draw_count = 450
        })
        const frame = f.frame('GachaGetNewPlayerHero', {
            pool_id: 9001,
            item_id: heroId,
            item_id_repeated: [heroId, heroId, heroId],
        })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9704).rsp) throw Error('choice-overflow-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.dispatch(frame), /choice-overflow-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const { data, packets } = f.dispatch(frame)
        assert.equal(f.count(1100015), 5)
        assert.deepEqual(
            data.rewards.rewards.map((r) => r.display_items.map((card) => [card.itemid, card.itemnum])),
            [[[1100015, 1]], [[502001, 50]], [[502001, 50]]],
        )
        assert.equal(f.count(502001), 100)
        assert.deepEqual(
            data.rewards.rewards.map((r) => [r.itemid, r.itemnum]),
            [
                [1100015, 1],
                [502001, 50],
                [502001, 50],
            ],
        )
        assert.equal(data.gachaPool.received_self_choose_count, 3)
        assert.equal(f.state().heroAcquisitionCounts[heroId], 4)
        assert.equal(f.state().player.heros_info.heros.find((h) => h.conf_id === heroId).hero_grade, 1)
        assert(
            packets
                .slice(
                    0,
                    packets.findIndex((p) => p.id === 9704),
                )
                .some((p) => p.id === 5008),
        )
        assert.deepEqual(f.dispatch(frame).data.rewards.rewards, [])
        assert.equal(f.count(502001), 100)
    } finally {
        f.store.close()
    }
})

test('real 9701 observations unlock 9704 once; owned choice delivers a shard without new draws, pity resets or extra currency', () => {
    const f = fixture('self-choice-real-draws', { rng: (max) => max - 1 })
    try {
        ownHero(f, 107002)
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(f.tables, s, [{ itemtype: 3, itemid: 501000, itemnum: 50 }]),
        )
        f.call('GachaDraw', { pool_id: 9001, draw_count: 1 })
        let last
        for (let i = 0; i < 5; i++) {
            last = f.frame('GachaDraw', { pool_id: 9001, draw_count: 10 })
            f.dispatch(last)
        }
        assert.equal(f.pool().pool_draw_count, 51)
        const before = structuredClone(f.state().gacha.pools[9001].pity),
            history = f.state().gacha.history.length,
            shards = f.count(1100015),
            extras = f.count(502001)
        const { packets, data } = f.claim()
        assert.equal(data.rewards.src, 141)
        assert(data.rewards.rewards.some((i) => i.itemtype === 3 && i.itemid === 1100015 && i.itemnum === 1))
        assert.equal(f.count(1100015), shards + 1)
        assert.equal(f.count(502001), extras)
        assert.equal(data.gachaPool.pool_draw_count, 51)
        assert(data.gachaPool.received_self_choose)
        assert.deepEqual(f.state().gacha.pools[9001].pity, before)
        assert.equal(f.state().gacha.history.length, history)
        const ack = packets.findIndex((p) => p.id === 9704)
        assert(packets.slice(0, ack).some((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id))
        const saved = structuredClone(f.state())
        assert.deepEqual(f.claim().data.rewards.rewards, [])
        assert.deepEqual(f.state(), saved)
        assert.throws(
            () => f.claim(109001),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), saved)
        // A cached draw response must not restore received_self_choose=false.
        assert(f.dispatch(last).data.pool_info.gacha_pool.received_self_choose)
        assert.deepEqual(f.state(), saved)
        f.call('EnterGame', { open_id: 'self-choice-real-draws' }, {})
        assert(f.pool().received_self_choose)
        assert.deepEqual(f.claim().data.rewards.rewards, [])
    } finally {
        f.store.close()
    }
})
test('earned self-choice remains claimable after closure and a new hero is synchronized before its common reward page', () => {
    let randomCalls = 0
    const f = fixture('self-choice-new-hero', {
        rng: () => {
            randomCalls++
            return 0
        },
        gachaPolicy: { missing_schedule: 'closed' },
    })
    try {
        f.call('GachaData')
        f.store.transact(f.session.id, 0, (s) => {
            s.gacha.pools[9001].gacha_pool.pool_draw_count = 50
            s.player.heros_info.heros = s.player.heros_info.heros.filter((h) => h.conf_id !== 109001)
        })
        f.session.syncCache.clear()
        const before = randomCalls,
            { packets, data } = f.claim(109001)
        assert.equal(randomCalls, before)
        assert(data.rewards.rewards.some((i) => i.itemtype === 1 && i.itemid === 109001 && i.itemnum === 1))
        const hero = data.rewards.rewards.find((i) => i.itemtype === 1 && i.itemid === 109001)
        assert.equal(hero.first_get, true)
        assert.equal(hero.display_items.length, 1)
        assert.equal(hero.display_items[0].first_get, true)
        assert.equal(hero.full_resonance, undefined)
        assert(f.state().player.heros_info.heros.some((h) => h.conf_id === 109001 && !h.trail))
        const ack = packets.findIndex((p) => p.id === 9704),
            sync = f.protocol.byName.get('CSProtoSyncPlayerData').id
        assert(
            packets
                .slice(0, ack)
                .filter((p) => p.id === sync)
                .some((p) =>
                    f.protocol
                        .decode(f.protocol.byId.get(sync).rsp, p.payload)
                        .heros_info?.heros.some((h) => h.conf_id === 109001),
                ),
        )
        assert(data.gachaPool.received_self_choose)
        assert.equal(data.gachaPool.pool_draw_count, 50)
    } finally {
        f.store.close()
    }
})
test('the current candidate list and threshold are enforced and failed conversion never consumes the once-only claim', () => {
    const f = fixture('self-choice-errors'),
        hero = f.tables.find('hero', 107002),
        original = hero.gradeUpItem
    try {
        ownHero(f, 107002)
        f.call('GachaData')
        assert.throws(
            () => f.claim(101010, 1001),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.throws(
            () => f.claim(199001),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        f.store.transact(f.session.id, 0, (s) => (s.gacha.pools[9001].gacha_pool.pool_draw_count = 49))
        const under = structuredClone(f.state())
        assert.throws(
            () => f.claim(),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), under)
        f.store.transact(f.session.id, 0, (s) => (s.gacha.pools[9001].gacha_pool.pool_draw_count = 50))
        hero.gradeUpItem = Array(6).fill('4294967295#1').join('|')
        const before = structuredClone(f.state())
        assert.throws(
            () => f.claim(),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
        assert(!f.pool().received_self_choose)
    } finally {
        hero.gradeUpItem = original
        f.store.close()
    }
})

test('9704 retry of a partial choice never consumes the next available selection', () => {
    const f = fixture('choice-request-retry')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.gacha.pools[9001].gacha_pool.pool_draw_count = 450
        })
        const pick = { pool_id: 9001, item_id: 107002, item_id_repeated: [107002] }
        const request = f.frame('GachaGetNewPlayerHero', pick)
        const first = f.dispatch(request)
        assert.equal(first.data.gachaPool.received_self_choose_count, 1)
        const before = structuredClone(f.state())
        assert.deepEqual(f.dispatch(request).data.rewards.rewards, [])
        assert.deepEqual(f.state(), before)
        const different = f.frame('GachaGetNewPlayerHero', { ...pick, item_id: 109001, item_id_repeated: [109001] })
        assert.throws(() => f.dispatch({ ...different, seq: request.seq }), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(f.state(), before)
        const second = f.call('GachaGetNewPlayerHero', pick)
        assert.equal(second.data.gachaPool.received_self_choose_count, 2)
        assert.equal(f.state().heroAcquisitionCounts[107002], 2)
        const old = f.dispatch(request)
        assert.deepEqual(old.data.rewards.rewards, [])
        assert.equal(old.data.gachaPool.received_self_choose_count, 2)
        assert.equal(f.claim(109001).data.gachaPool.received_self_choose_count, 3)
    } finally {
        f.store.close()
    }
})

test('9700 and 9704 preserve a legacy receipt even with a default zero count', (t) => {
    const f = fixture('choice-zero-count')
    t.after(() => f.store.close())
    const current = () => f.call('GachaData').data.gacha_pools.find((p) => p.gacha_pool.pool_id === 9001).gacha_pool
    current()
    const set = (patch) =>
        f.store.transact(f.session.id, 0, (s) => Object.assign(s.gacha.pools[9001].gacha_pool, patch))
    set({ pool_draw_count: 50, received_self_choose: true, received_self_choose_count: 0 })
    assert.equal(current().received_self_choose_count, 1)
    const before = structuredClone(f.state().player)
    assert.deepEqual(f.claim().data.rewards.rewards, [])
    assert.deepEqual(f.state().player, before)
    set({ pool_draw_count: 250 })
    assert.equal(f.claim().data.gachaPool.received_self_choose_count, 2)
    set({ received_self_choose: false })
    assert.equal(current().received_self_choose, true)
    assert.equal(current().received_self_choose_count, 2)
})

test('self-choice repeats every selfChooseLoop draws by cumulative count and legacy once-claimed saves keep counting as one', () => {
    const f = fixture('self-choice-loop'),
        config = f.tables.get('gacha').find((row) => row.gachaId === 9001),
        setDraws = (n) =>
            f.store.transact(f.session.id, 0, (s) => (s.gacha.pools[9001].gacha_pool.pool_draw_count = n)),
        fail = (id, code = ErrorCode.InvalidArgument) =>
            assert.throws(
                () => f.claim(id),
                (e) => e.code === code,
            )
    try {
        assert.equal(config.selfChoose, 50)
        assert.equal(config.selfChooseLoop, 200)
        f.call('GachaData')
        setDraws(50)
        assert.equal(f.claim(107002).data.gachaPool.received_self_choose_count, 1)
        // 同一档位内再次领取：不论选原英雄还是其他英雄，都没有新额度。
        setDraws(249)
        assert.deepEqual(f.claim(107002).data.rewards.rewards, [])
        fail(109001)
        assert.equal(f.pool().received_self_choose_count, 1)
        // 累计 250 抽获得第二次，可以选另一个英雄。
        setDraws(250)
        const second = f.claim(109001)
        assert.equal(second.data.gachaPool.received_self_choose_count, 2)
        assert(second.data.gachaPool.received_self_choose)
        assert(second.data.rewards.rewards.length > 0)
        assert.equal(f.state().gacha.pools[9001].self_choose_item_id, 109001)
        // 额度用完后同样只接受最近一次所选英雄。
        assert.deepEqual(f.claim(109001).data.rewards.rewards, [])
        fail(111001)
        // 跨多个档位后可以连续领取，直到追平应得次数。
        setDraws(650)
        assert.equal(f.claim(111001).data.gachaPool.received_self_choose_count, 3)
        assert.equal(f.claim(108002).data.gachaPool.received_self_choose_count, 4)
        fail(109002)
        // 旧存档只有布尔值，没有次数字段：视为已领 1 次。
        f.store.transact(f.session.id, 0, (s) => {
            delete s.gacha.pools[9001].gacha_pool.received_self_choose_count
            s.gacha.pools[9001].gacha_pool.pool_draw_count = 249
            s.gacha.pools[9001].self_choose_item_id = 107002
        })
        assert.equal(
            f.call('GachaData').data.gacha_pools.find((p) => p.gacha_pool.pool_id === 9001).gacha_pool
                .received_self_choose_count,
            1,
        )
        fail(109001)
        setDraws(250)
        assert.equal(f.claim(109001).data.gachaPool.received_self_choose_count, 2)
    } finally {
        f.store.close()
    }
})

test('one request can spend several self-choice claims on any combination of heroes, and over-selection is rejected atomically', () => {
    const f = fixture('self-choice-multi'),
        setDraws = (n) =>
            f.store.transact(f.session.id, 0, (s) => (s.gacha.pools[9001].gacha_pool.pool_draw_count = n)),
        claimMany = (ids) => f.call('GachaGetNewPlayerHero', { pool_id: 9001, item_id: ids[0], item_id_repeated: ids })
    try {
        f.call('GachaData')
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.heros = s.player.heros_info.heros.filter((h) => ![109001, 111001].includes(h.conf_id))
        })
        f.session.syncCache.clear()
        // 累计 450 抽共 3 次：选择数超过可用次数时整体拒绝，存档不变。
        setDraws(450)
        const before = structuredClone(f.state())
        assert.throws(
            () => claimMany([109001, 109001, 111001, 111001]),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => claimMany([109001, 199001]),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), before)
        // 2 个 109001 + 1 个 111001：第一个是新英雄，重复的转换为碎片。
        const { data } = claimMany([109001, 109001, 111001])
        const rewards = data.rewards.rewards
        assert.equal(rewards.filter((i) => i.itemtype === 1 && i.itemid === 109001).length, 1)
        assert.equal(rewards.filter((i) => i.itemtype === 1 && i.itemid === 111001).length, 1)
        // 与十连一致，转换出的碎片逐次保留：只有第二个 109001 转换，所以恰好一条碎片。
        assert.equal(rewards.filter((i) => i.itemtype === 3).length, 1)
        assert.equal(data.gachaPool.received_self_choose_count, 3)
        assert(f.state().player.heros_info.heros.some((h) => h.conf_id === 109001 && !h.trail))
        assert.equal(f.state().heroAcquisitionCounts[109001], 2)
        // 额度用完：同一批（顺序无关）重复提交视为幂等，不同组合被拒绝。
        const saved = structuredClone(f.state())
        assert.deepEqual(claimMany([111001, 109001, 109001]).data.rewards.rewards, [])
        assert.throws(
            () => claimMany([109001]),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), saved)
        // 可以少选，剩余额度保留到下次。
        setDraws(1050)
        assert.equal(claimMany([108002]).data.gachaPool.received_self_choose_count, 4)
        assert.equal(claimMany([108002, 109002]).data.gachaPool.received_self_choose_count, 6)
    } finally {
        f.store.close()
    }
})
