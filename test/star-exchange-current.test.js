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
