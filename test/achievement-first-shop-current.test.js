import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import { savedRow } from './helpers/committed-player.js'

test('one accepted current-shop purchase completes the configured OR goal without inferring prior purchases from stock or quotas', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        now = 1800000000,
        account = 'achievement-first-shop-current',
        achievement = 2050008,
        shop = 200011,
        goods = 2070101
    const row = store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        // Qualified legacy account checkpoint; neither its existing sugar nor
        // the old refresh quota is proof of this new purchase source.
        delete state.starterProfile
        state.characterCustomized = true
        state.tasks = []
        state.taskRecords = tables
            .get('task')
            .filter((r) => r.type === 1)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        grantRewards(tables, state, [
            { itemtype: 3, itemid: 360004, itemnum: 2 },
            { itemtype: 10, itemid: 103, itemnum: 100 },
        ])
        state.shopPurchases = { [shop + ':' + goods]: { period: 0, count: 1 } }
        return state
    })
    const game = new Game(protocol, store, tables, { clock: () => now }),
        session = {}
    let seq = 1
    const call = (name, request = {}, target = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(row.id).state,
        sql = () => savedRow(store, row.id),
        amount = (s) => s.player.sbag_infos.items.filter((i) => i.itemid === 360004).reduce((n, i) => n + i.itemnum, 0),
        balance = (s) => BigInt(s.player.attr_infos.attrs.find((a) => a.attr_id === 103).attr_val),
        request = { shop_id: shop, items: [{ slot_id: goods, goods_id: goods, times: 1 }] },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        const rule = achievementCatalogue(tables).rules.get(achievement)
        assert.equal(tables.find('achievement', achievement).finishCondition, '(12013#200001#1)||(12013#200011#1)')
        assert.deepEqual(rule.shopPurchaseAlternative.shops, [200001, 200011])
        call('EnterGame', { open_id: account })
        assert.equal(state().achievements.entries[achievement]?.value ?? 0, 0)
        assert.equal(state().firstShopPurchaseProgress, undefined)
        const before = store.load(row.id),
            beforeSQL = sql(),
            encode = protocol.encode,
            syncSchema = protocol.byName.get('CSProtoAchievementSync').rsp
        protocol.encode = function (schema, ...args) {
            if (schema === syncSchema) throw Error('first shop achievement codec failure')
            return encode.call(this, schema, ...args)
        }
        try {
            assert.throws(() => call('ShopBuyItems', request), /first shop achievement codec failure/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(store.load(row.id), before)
        assert.deepEqual(sql(), beforeSQL)
        const packets = call('ShopBuyItems', request),
            sync = packets.find((p) => p.id === protocol.byName.get('CSProtoAchievementSync').id),
            ack = packets.find((p) => p.id === protocol.byName.get('CSProtoShopBuyItems').id),
            entry = decode(sync).achievements.find((a) => a.id === achievement)
        assert(packets.indexOf(sync) < packets.indexOf(ack))
        // 200011 is the second configured alternative. The client displays the maximum.
        assert.deepEqual(entry.count, [0, 1])
        assert.equal(Math.max(...entry.count), 1)
        assert.equal(entry.is_reward, true)
        assert.deepEqual(entry.sub_ach_id, [achievement])
        assert.deepEqual(entry.sub_ach_fini_time, [String(now)])
        assert.equal(entry.finish_time, String(now))
        assert.equal(amount(state()), amount(before.state) + 1)
        assert.equal(balance(state()), balance(before.state) - 2n)
        assert.deepEqual(state().firstShopPurchaseProgress, { version: 1, shops: [shop] })
        assert.deepEqual(JSON.parse(sql().state).firstShopPurchaseProgress, state().firstShopPurchaseProgress)
        call('AchievementReward', { u32: achievement })
        const claimed = state().achievements.entries[achievement]
        assert(claimed.claimed)
        const again = call('AchievementReward', { u32: achievement })
        assert.deepEqual(
            decode(again.find((p) => p.id === protocol.byName.get('CSProtoAchievementReward').id)).rewards,
            [],
        )
        assert.deepEqual(state().achievements.entries[achievement], claimed)
        // A new session reads the durable source and terminal claim rather
        // than replaying the buy or recovering it from current inventory.
        call('EnterGame', { open_id: account }, {})
        assert.deepEqual(state().firstShopPurchaseProgress, { version: 1, shops: [shop] })
        assert.deepEqual(state().achievements.entries[achievement], claimed)
        assert.equal(amount(state()), amount(before.state) + 1)
    } finally {
        store.close()
    }
})
