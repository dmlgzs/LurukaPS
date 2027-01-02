import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { prepareNovicePack } from '../src/novice-pack.js'
import { ErrorCode } from '../src/error-codes.js'

// F112/P4：新手礼包按「奖励行 ID」领取，同一 day 允许多行。
// 客户端证据：NovicePackInfo.already_fetched 是 repeated uint32（Mall.proto:131-137），
// 18041 的请求是 CSUint32（protocol.json:4423）；mall_shop_giftpack_login 的唯一键是 id，
// day 只是解锁门槛。dump.cs:686527 的参数名 day 是历史命名：同日多行时 day 不唯一，
// 而 already_fetched 回传的就是行 ID，所以请求必须用同一命名空间。
// 上游 68b952e3 做了同样的改动（对照，不照抄协议）。

const cfg = configuration(),
    protocol = new Protocol(cfg.base)

function fixture({ editRows } = {}) {
    let now = 1800000000,
        seq = 1
    const tables = new Tables(cfg.tables),
        loginRows = tables.get('mall_shop_giftpack_login'),
        shop = tables
            .get('mall_shop')
            .find((row) => String(row.ModulePath ?? '').split('/').at(-1) === 'ModuleShopSpecialGift.prefab'),
        [, groupId] = String(shop.param).split('#').map(Number),
        shopId = shop.shopId,
        goodsId = String(shop.goodsListPurchase).split('|').filter(Boolean).map(Number)[0],
        goods = tables.get('mall_pay_goods').find((row) => row.goodsId === goodsId),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => now, offlinePayments: true })
    editRows?.(loginRows)
    const call = (name, body = {}, who = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(who, {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, body) : Buffer.alloc(0),
        })
    }
    call('EnterGame', { open_id: 'f112-novice-pack' })
    return {
        tables,
        store,
        call,
        shopId,
        groupId,
        goodsId,
        rows: loginRows.filter((row) => row.groupId === groupId),
        state: () => store.load(session.id).state,
        bonus: () => prepareNovicePack(tables, store.load(session.id).state, now).payload,
        claim: (id) => call('MallGetNovicePackReward', { u32: id }),
        setNow: (value) => {
            now = value
        },
        now: () => now,
        close: () => store.close(),
    }
}
const buy = (f) =>
    f.call('PlayerMallCreatePayOrder', {
        pay_shop_id: f.shopId,
        pay_goods_id: f.goodsId,
        buy_count: 1,
        product_id: 'lurukaps-offline:f112-novice:activity_gift_1',
        amount: '0',
    })
const rewards = (packets) => {
    const packet = packets.find((row) => row.id === 18041)
    return packet && protocol.decode(protocol.byId.get(18041).rsp, packet.payload)
}

test('same-day reward rows are independent IDs and login days stop at maxDay, not row count', () => {
    const f = fixture({
        editRows: (rows) => {
            for (const row of rows) if (row.groupId === 101) row.day = 1
        },
    })
    try {
        buy(f)
        assert.equal(f.bonus().login_days, 1)
        const ids = f.rows.map((row) => row.id)
        assert(ids.length >= 3)
        for (const id of ids) {
            const granted = rewards(f.claim(id))
            assert(granted, 'row ' + id)
        }
        assert.deepEqual(f.bonus().already_fetched, ids)
        for (let i = 0; i < 5; i++) {
            f.setNow(f.now() + 86400)
            f.call('PlayerMallGetPayGoodsList', { pay_shop_id: f.shopId })
        }
        assert.equal(f.bonus().login_days, 1, 'counting rows instead of maxDay would have grown to 3')
    } finally {
        f.close()
    }
})

test('the claim request is the reward row ID, not the day', () => {
    const f = fixture({
        editRows: (rows) => {
            rows.find((row) => row.groupId === 101 && row.id === 1).id = 101
        },
    })
    try {
        buy(f)
        assert.throws(
            () => f.claim(1),
            (error) => error.code === ErrorCode.InvalidArgument,
            'day 1 is not a reward identity once the row ID differs',
        )
        f.claim(101)
        assert.deepEqual(f.bonus().already_fetched, [101])
        assert.deepEqual(rewards(f.claim(101)).rewards, [])
    } finally {
        f.close()
    }
})

test('duplicate reward identities are rejected instead of silently collapsing rows', () => {
    const tables = new Tables(cfg.tables),
        rows = tables.get('mall_shop_giftpack_login')
    rows.find((row) => row.groupId === 101 && row.id === 2).id = 1
    assert.throws(
        () => prepareNovicePack(tables, {}, 1800000000),
        (error) => error.code === ErrorCode.MallConfigError,
    )
})

test('a non-positive day is rejected even when the row ID is valid', () => {
    const tables = new Tables(cfg.tables),
        rows = tables.get('mall_shop_giftpack_login')
    rows.find((row) => row.groupId === 101 && row.id === 2).day = 0
    assert.throws(
        () => prepareNovicePack(tables, {}, 1800000000),
        (error) => error.code === ErrorCode.MallConfigError,
    )
})
