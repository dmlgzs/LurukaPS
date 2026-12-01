import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'

test('current12061 completes only after an accepted matching shop purchase, with atomic eggs/cost/progress, replay and one Journey reward', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 }),
        account = 'journey-shop-purchase-current',
        shop = 200024,
        eggGoods = 2040402,
        targetId = 2030507,
        taskId = 30507
    let seq = 1,
        session = {}
    store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        delete state.starterProfile
        state.player.basic_info.lv = 40
        return state
    })
    const frame = (name, value = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return { id: e.id, seq: seq++, payload: e.req ? protocol.encode(e.req, value) : Buffer.alloc(0) }
    }
    const call = (name, value) => game.dispatch(session, frame(name, value)),
        state = () => store.load(session.id).state,
        decode = (packets, name) => {
            const e = protocol.byName.get(name),
                p = packets.find((p) => p.id === e.id)
            assert(p, name)
            return protocol.decode(e.rsp, p.payload)
        },
        snapshotTarget = (packets) =>
            decode(packets, 'SCProtoJourneySync').journey_target.find((r) => r.target_id === targetId),
        basket = (goods) => ({ shop_id: shop, items: [{ slot_id: goods, goods_id: goods, times: 1 }] })
    try {
        call('EnterGame', { open_id: account })
        store.transact(session.id, 0, (saved) => {
            // Only tab/cash/owned-item and historical-quota checkpoints. None
            // is evidence of a new accepted qualifying purchase.
            saved.journey.tasks[20000] = { complete: true, claimed: true }
            saved.journey.claimRevision++
            grantRewards(tables, saved, [
                { itemtype: 10, itemid: 103, itemnum: 1000000 },
                { itemtype: 14, itemid: 30101003, itemnum: 1 },
            ])
            saved.shopPurchases ??= {}
            saved.shopPurchases[shop + ':' + eggGoods] = { period: 0, count: 1 }
        })
        session = {}
        const entered = call('EnterGame', { open_id: account })
        assert.equal(tables.find('journey_task_target', targetId).condition, '12061|200024|14|0|0|1')
        assert.equal(
            snapshotTarget(entered).target_progress[0].condition_val,
            0,
            'owned eggs and legacy quota are not purchase history',
        )
        call('ShopBuyItems', basket(2040102))
        assert.equal(state().journey.targets[targetId]?.value ?? 0, 0, 'same-shop ordinary items do not count as eggs')
        const request = frame('ShopBuyItems', basket(eggGoods)),
            before = store.load(session.id),
            encode = protocol.encode.bind(protocol),
            schema = protocol.byName.get('CSProtoShopBuyItems').rsp
        try {
            protocol.encode = (name, value) => {
                if (name === schema) throw Error('shop journey purchase codec')
                return encode(name, value)
            }
            assert.throws(() => game.dispatch(session, request), /shop journey purchase codec/)
            assert.deepEqual(store.load(session.id), before)
        } finally {
            protocol.encode = encode
        }
        const replay = new ReplayWindow()
        let packets
        const send = (request) => {
            const cached = replay.find(request)
            if (cached) return cached
            packets = game.dispatch(session, request)
            const buffers = packets.map((p) => encodeFrame(p, p.payload))
            replay.save(request, buffers)
            return buffers
        }
        const response = send(request),
            purchased = store.load(session.id),
            projected = snapshotTarget(packets)
        assert.equal(purchased.state.petEggs.length, before.state.petEggs.length + 1)
        assert(
            purchased.state.player.attr_infos.attrs.some(
                (a) =>
                    a.attr_id === 103 &&
                    BigInt(a.attr_val) <
                        BigInt(before.state.player.attr_infos.attrs.find((a) => a.attr_id === 103).attr_val),
            ),
        )
        assert.equal(projected.target_progress[0].condition_val, 1)
        assert.equal(projected.target_reward_status, 1)
        assert(
            packets.findIndex((p) => p.id === protocol.byName.get('SCProtoJourneySync').id) <
                packets.findIndex((p) => p.id === request.id),
        )
        assert.deepEqual(send(request), response)
        assert.deepEqual(store.load(session.id), purchased)
        const gold = state().player.basic_info.gold,
            claimed = call('JourneyTaskFinish', { u32s: [taskId] })
        assert(
            decode(claimed, 'CSProtoJourneyTaskFinish').rewards.some(
                (r) => r.itemtype === 10 && r.itemid === 2 && r.itemnum === 5000,
            ),
        )
        assert.equal(state().player.basic_info.gold, gold + 5000)
        assert.equal(state().journey.targets[targetId].claimed, true)
        assert.deepEqual(decode(call('JourneyTaskFinish', { u32s: [taskId] }), 'CSProtoJourneyTaskFinish').rewards, [])
        const progress = structuredClone(state().shopPurchaseProgress)
        assert.equal(progress.version, 1)
        store.flushPending()
        const persisted = JSON.parse(
            store.db.prepare('SELECT state FROM players WHERE account_id=?').get(session.id).state,
        )
        assert.deepEqual(persisted.shopPurchaseProgress, progress)
        session = {}
        const cold = call('EnterGame', { open_id: account })
        assert.equal(snapshotTarget(cold).target_reward_status, 2)
        assert.deepEqual(state().shopPurchaseProgress, progress)
    } finally {
        store.close()
    }
})
