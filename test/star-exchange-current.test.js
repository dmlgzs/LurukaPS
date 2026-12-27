import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

const read = (f, packets, id) =>
    f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
const balance = (f, id) => Number(f.state().player.attr_infos.attrs.find((a) => a.attr_id === id)?.attr_val ?? 0)
const fund = (f, entries) =>
    f.store.transact(f.session.id, 0, (s) =>
        grantRewards(
            f.tables,
            s,
            entries.map(([itemid, itemnum]) => ({ itemtype: 10, itemid, itemnum })),
        ),
    )

test('9701 one free slot admits one full ten-pull without trimming rewards or charging on retry', () => {
    const f = petModelFixture('gacha-last-slot')
    try {
        f.tables.cache.set(
            'game',
            f.tables.get('game').map((row) => (row.title === 'BAG_LIMIT_SOULESSENCE' ? { ...row, value: '1' } : row)),
        )
        f.game.rng = (n) => n - 1
        fund(f, [[1, 3200]])
        const frame = {
            id: 9701,
            seq: 803,
            payload: f.protocol.encode(f.protocol.byId.get(9701).req, { pool_id: 2002, draw_count: 10 }),
        }
        const first = read(f, f.game.dispatch(f.session, frame), 9701)
        assert.equal(f.state().gacha.history.length, 10)
        assert(f.state().player.soulessence_infos.soulessences.length > 1)
        assert.equal(balance(f, 1), 1600)
        assert.deepEqual(read(f, f.game.dispatch(f.session, frame), 9701), first)
        assert.throws(() => f.game.dispatch(f.session, { ...frame, seq: 804 }), { code: ErrorCode.SoulEssenceBagFull })
        assert.equal(balance(f, 1), 1600)
        assert.equal(f.state().gacha.history.length, 10)
    } finally {
        f.store.close()
    }
})
test('9701 rejects a full soul bag before payment but an existing draw receipt still replays', () => {
    const f = petModelFixture('gacha-capacity')
    try {
        // Use one slot to reach the same threshold without creating 5000 instances.
        f.tables.cache.set(
            'game',
            f.tables.get('game').map((row) => (row.title === 'BAG_LIMIT_SOULESSENCE' ? { ...row, value: '1' } : row)),
        )
        f.game.rng = (n) => n - 1
        fund(f, [[1, 320]])
        const request = {
            id: 9701,
            seq: 801,
            payload: f.protocol.encode(f.protocol.byId.get(9701).req, { pool_id: 2002, draw_count: 1 }),
        }
        const first = read(f, f.game.dispatch(f.session, request), 9701)
        assert.equal(f.state().player.soulessence_infos.soulessences.length, 1)
        assert.equal(balance(f, 1), 160)
        const paid = structuredClone(f.state())
        assert.throws(() => f.game.dispatch(f.session, { ...request, seq: 802 }), {
            code: ErrorCode.SoulEssenceBagFull,
        })
        assert.deepEqual(f.state(), paid)
        assert.deepEqual(read(f, f.game.dispatch(f.session, request), 9701), first)
        assert.equal(balance(f, 1), 160)
        assert.equal(f.state().gacha.history.length, 1)
        assert.equal(f.state().player.soulessence_infos.soulessences.length, 1)
    } finally {
        f.store.close()
    }
})

test('9701 and the mall use the same paid wallet, respecting debt, shortage and shared pity', () => {
    const f = petModelFixture('stars-shortfall-draw')
    f.game.rng = (n) => n - 1
    try {
        const draw = { pool_id: 2001, draw_count: 1 }
        const frame = { id: 9701, seq: 501, payload: f.protocol.encode(f.protocol.byId.get(9701).req, draw) }
        const dispatch = () => f.game.dispatch(f.session, frame)
        const edit = (fn) => f.store.transact(f.session.id, 0, fn)
        const debt = () =>
            edit((s) => {
                s.mallDebtPack = { debt_list: [{ item_type: 10, item_id: 901, item_debt: '1' }] }
            })
        fund(f, [
            [1, 100],
            [901, 100],
            [902, 20],
        ])
        debt()
        const before = structuredClone(f.state())
        assert.throws(dispatch, { code: ErrorCode.FunctionClosed })
        assert.throws(() => f.call('MallExchangeDiamond', { u32: 60 }), { code: ErrorCode.FunctionClosed })
        assert.throws(
            () => f.call('PlayerMallBuyDiamondGoods', { diamond_shop_id: 403, diamond_goods_id: 40302, buy_count: 1 }),
            { code: ErrorCode.FunctionClosed },
        )
        assert.deepEqual(f.state(), before)
        edit((s) => {
            delete s.mallDebtPack
        })
        const data = read(f, dispatch(), 9701)
        assert.equal(data.gacha_results.length, 1)
        assert.deepEqual([balance(f, 1), balance(f, 901), balance(f, 902)], [0, 60, 0])
        const shared = data.other_pool_infos.find((p) => p.gacha_pool.pool_id === 2002)
        assert(shared)
        assert.equal(shared.gacha_pool.pool_draw_count, 0)
        assert.equal(shared.pity.find((p) => p.pity_id === 201).pity_count, 1)
        assert.equal(data.pool_info.pity.find((p) => p.pity_id === 201).pity_count, 1)
        debt()
        const paid = structuredClone(f.state())
        assert.deepEqual(read(f, dispatch(), 9701), data)
        assert.deepEqual(f.state().gacha, paid.gacha)
        assert.deepEqual([balance(f, 1), balance(f, 901), balance(f, 902)], [0, 60, 0])
    } finally {
        f.store.close()
    }
})

test('18047 converts just the missing currency before 18031 buys the selected ticket', () => {
    const f = petModelFixture('stars-shortfall-current')
    try {
        const convert = (amount) => f.call('MallExchangeDiamond', { u32: amount })
        const buy = () =>
            f.call('PlayerMallBuyDiamondGoods', { diamond_shop_id: 403, diamond_goods_id: 40302, buy_count: 2 })
        fund(f, [
            [1, 100],
            [901, 200],
            [902, 60],
        ])
        const before = structuredClone(f.state())
        assert.throws(() => convert(261), { code: ErrorCode.ItemNotEnough })
        assert.deepEqual(f.state(), before)
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(18047).rsp) throw Error('convert-ack')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => convert(220), /convert-ack/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const converted = convert(220)
        const stock = read(f, converted, 5008)
        assert.equal(stock.basic_info.diamond, 320)
        assert.equal(converted.filter((p) => p.id === 5008).length, 1)
        assert(converted.findIndex((p) => p.id === 5008) < converted.findIndex((p) => p.id === 18047))
        assert.deepEqual(
            read(f, converted, 18047).rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [[10, 1, 220]],
        )
        assert.deepEqual([balance(f, 901), balance(f, 902)], [40, 0])
        const bought = buy()
        const reply = read(f, bought, 18031)
        assert.equal(reply.diamond_goods.curr_purchase_num, 2)
        assert.deepEqual(
            reply.diamond_rewards.rewards.map((r) => [r.itemid, r.itemnum]),
            [[501002, 2]],
        )
        assert.equal(bought.filter((p) => p.id === 5008).length, 1)
        assert(bought.findIndex((p) => p.id === 5008) < bought.findIndex((p) => p.id === 18031))
        assert.equal(read(f, bought, 5008).basic_info.diamond, 0)
        assert.deepEqual([balance(f, 1), balance(f, 901), balance(f, 902)], [0, 40, 0])
        assert.throws(buy, { code: ErrorCode.ItemNotEnough })
    } finally {
        f.store.close()
    }
})
