import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { prepareNovicePack } from '../src/novice-pack.js'

test('current same-day novice rewards use row IDs, remain independently claimable and preserve rollback and old earned history', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {},
        shop = tables.get('mall_shop').find((r) => String(r.ModulePath).endsWith('/ModuleShopSpecialGift.prefab')),
        goods = tables.get('mall_pay_goods').find((r) => r.goodsId === Number(shop.goodsListPurchase)),
        sdk = tables.find('purchase_sdk', goods.purchaseSdkID),
        group = Number(shop.param.split('#')[1]),
        rows = tables
            .get('mall_shop_giftpack_login')
            .filter((r) => r.groupId === group)
            .sort((a, b) => a.id - b.id)
    let now = 1800000000,
        seq = 1
    const game = new Game(protocol, store, tables, { clock: () => now, offlinePayments: true }),
        call = (name, body, who = session) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(who, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, body) })
        },
        state = () => store.load(session.id).state,
        bonus = () => prepareNovicePack(tables, state(), now).payload,
        claim = (id) => {
            const frames = call('MallGetNovicePackReward', { u32: id }),
                entry = protocol.byName.get('CSProtoMallGetNovicePackReward')
            return { frames, reward: protocol.decode(entry.rsp, frames.find((r) => r.id === entry.id).payload) }
        },
        encode = protocol.encode.bind(protocol)
    try {
        assert(
            rows.length > 1 && rows.every((r) => r.day === 1),
            'use the actual new shared-day table, not altered source rows',
        )
        call('EnterGame', { open_id: 'hot-update-novice-current' })
        assert.equal(bonus().bought, false, 'unbought login must not fail on valid shared-day configuration')
        call('PlayerMallCreatePayOrder', {
            pay_shop_id: shop.shopId,
            pay_goods_id: goods.goodsId,
            buy_count: 1,
            product_id: `lurukaps-offline:hotpack-0001:${sdk.itemId}`,
            amount: '0',
        })
        assert.equal(bonus().login_days, 1)
        const target = rows[1],
            before = structuredClone(store.load(session.id)),
            responseType = protocol.byName.get('CSProtoMallGetNovicePackReward').rsp
        assert.notEqual(target.id, target.day)
        protocol.encode = (type, value) => {
            if (type === responseType) throw Error('novice-current-codec')
            return encode(type, value)
        }
        assert.throws(() => claim(target.id), /novice-current-codec/)
        protocol.encode = encode
        assert.deepEqual(store.load(session.id), before)
        const accepted = claim(target.id)
        assert(accepted.reward.rewards.length > 0)
        assert.deepEqual(bonus().already_fetched, [target.id])
        const sync = protocol.byName.get('SCProtoMallNovicePackSync').id,
            ack = protocol.byName.get('CSProtoMallGetNovicePackReward').id
        assert(accepted.frames.findIndex((r) => r.id === sync) < accepted.frames.findIndex((r) => r.id === ack))
        for (const row of rows) {
            if (row.id !== target.id) assert(claim(row.id).reward.rewards.length > 0)
            assert.deepEqual(claim(row.id).reward.rewards, [])
        }
        assert.deepEqual(
            bonus().already_fetched,
            rows.map((r) => r.id),
        )
        now += 8 * 86400
        call('EnterGame', { open_id: 'hot-update-novice-current' }, {})
        assert.equal(bonus().login_days, 1, 'the cap is the greatest required day, not the number of reward rows')
        assert.deepEqual(
            bonus().already_fetched,
            rows.map((r) => r.id),
        )
        // Existing observed days/claims remain facts when new requirements are lower.
        store.transact(session.id, 0, (s) => {
            const first = s.mall.novicePack.loginDays[0]
            s.mall.novicePack.loginDays = [first, first + 1, first + 2]
        })
        const priorDays = [...state().mall.novicePack.loginDays]
        assert.equal(bonus().login_days, 3)
        assert.deepEqual(state().mall.novicePack.loginDays, priorDays)
        assert.deepEqual(claim(rows[0].id).reward.rewards, [])
    } finally {
        protocol.encode = encode
        store.close()
    }
})
