import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { configTime } from '../src/shops.js'
import { grantRewards } from '../src/rewards.js'
import { spendCurrency } from '../src/inventory.js'
import { markAdminAcquisitionDraft, refundAcquisitionContext } from '../src/home-currency-acquisition.js'
import {
    withCurrencySpendingRequest,
    invokeResourceHandler,
    setCurrencySpendingRequest,
} from '../src/currency-spending-context.js'
import { battlePassTaskModel, battlePassTaskSnapshot } from '../src/battle-pass-tasks.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { ErrorCode } from '../src/error-codes.js'

function fixture(file) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(file),
        session = {},
        now = configTime(tables.get('goods').find((row) => row.goodsId === 1001715).startTime) + 86400,
        game = new Game(protocol, store, tables, { clock: () => now })
    let seq = 1
    const call = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
        })
    }
    const entryPackets = call('EnterGame', { open_id: 'current-pass-consumption' })
    return {
        tables,
        protocol,
        store,
        game,
        session,
        now,
        call,
        entryPackets,
        state: () => store.load(session.id).state,
    }
}

test('current15099 accumulates actual Flow shard debits across purchases, rollback and cold login without counting credits or admin changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-bp-consume-')),
        file = path.join(dir, 'test.sqlite')
    let f = fixture(file)
    const task = () =>
            battlePassTaskSnapshot(f.tables, f.state(), f.now).forever_task.find((row) => row.task_id === 1001306),
        rawCount = (s) => s.battlePass.seasons[s.battlePass.activeKey].tasks.forever.counts['spent:10:10011'] ?? 0,
        wallet = () => BigInt(f.state().player.attr_infos.attrs.find((row) => row.attr_id === 10011)?.attr_val ?? '0'),
        buy = (times) =>
            f.call('ShopBuyItems', { shop_id: 100103, items: [{ slot_id: 1001715, goods_id: 1001715, times }] }),
        give = (count) => f.call('GMCommand', { command: Buffer.from('give 10 10011 ' + count).toString('base64') })
    try {
        const row = battlePassTaskModel(f.tables).rows.find((entry) => entry.id === 1001306)
        assert(row.supported)
        assert.equal(row.condition, '15099|10|10011|20000')
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 45
            const attr = s.player.attr_infos.attrs.find((entry) => entry.attr_id === 10011)
            if (attr) attr.attr_val = '0'
            s.battlePass.seasons[s.battlePass.activeKey].tasks.forever.counts[15099] = 999999
        })
        assert.equal(task().curr_count, 0, 'an untyped legacy scalar is not this currency consumption')
        const poor = structuredClone(f.store.load(f.session.id))
        assert.throws(
            () => buy(1),
            (error) => error.code === ErrorCode.ItemNotEnough,
        )
        assert.deepEqual(f.store.load(f.session.id), poor)
        give(20010)
        assert.equal(task().curr_count, 0)
        assert.equal(wallet(), 20010n)
        const entry = f.protocol.byName.get('CSProtoShopBuyItems'),
            encode = f.protocol.encode,
            before = structuredClone(f.store.load(f.session.id)),
            held = f.state().battlePass
        f.protocol.encode = function (type, ...args) {
            if (type === entry.rsp) throw Error('consumption-ack-rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => buy(10000), /consumption-ack-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.store.load(f.session.id), before)
        assert.deepEqual(held, before.state.battlePass)
        const gold = f.state().player.basic_info.gold,
            packets = buy(10000),
            sync = f.protocol.byId.get(18006),
            push = packets.find((packet) => packet.id === sync.id)
        assert(push)
        assert.equal(
            f.protocol.decode(sync.rsp, push.payload).one_task.find((item) => item.task_id === row.id).curr_count,
            10000,
        )
        assert(packets.indexOf(push) < packets.findIndex((packet) => packet.id === entry.id))
        assert.equal(wallet(), 10010n)
        assert.equal(f.state().player.basic_info.gold, gold + 1000000)
        assert.equal(task().curr_count, 10000)
        // Isolated request-lifetime checks use cloned players, not a synthetic
        // opcode or a debit outside the actual purchase as migration evidence.
        const projected = structuredClone(f.state())
        let late
        withCurrencySpendingRequest(() => {
            setCurrencySpendingRequest(f.tables, f.now)
            invokeResourceHandler(() => {}, { state: projected }, {})
            grantRewards(
                f.tables,
                projected,
                [{ itemtype: 10, itemid: 10011, itemnum: 100 }],
                0,
                refundAcquisitionContext(),
            )
            assert.equal(rawCount(projected), 10000)
            spendCurrency(projected, 10011, 7)
            assert.equal(rawCount(projected), 10007, 'derived spending after the handler is still in the same request')
            late = Promise.resolve().then(() => spendCurrency(projected, 10011, 3))
        })
        await late
        assert.equal(rawCount(projected), 10007, 'an expired request cannot lend its clock to another debit')
        const admin = structuredClone(f.state())
        withCurrencySpendingRequest(() => {
            setCurrencySpendingRequest(f.tables, f.now)
            invokeResourceHandler(
                (c) => {
                    markAdminAcquisitionDraft(c.state)
                    spendCurrency(c.state, 10011, 10)
                },
                { state: admin },
                {},
            )
        })
        assert.equal(rawCount(admin), 10000)
        give(100)
        assert.equal(task().curr_count, 10000)
        f.store.close()
        f = null
        f = fixture(file)
        assert.equal(task().curr_count, 10000)
        buy(10000)
        assert.equal(task().curr_count, 20000)
        assert.equal(task().state, 1)
        assert.equal(wallet(), 110n)
        const claimed = f.call('BattlePassGetTaskReward', { task_id: row.id }),
            rewards = f.protocol.decode(
                f.protocol.byId.get(18002).rsp,
                claimed.find((packet) => packet.id === 18002).payload,
            )
        assert.equal(rewards.rewards[0].itemnum, 2000)
        assert.equal(task().state, 2)
        const level = prepareBattlePass(f.tables, f.state(), f.now).ledger
        const progress = [level.level, level.exp],
            repeated = f.call('BattlePassGetTaskReward', { task_id: row.id })
        assert.deepEqual(
            f.protocol.decode(f.protocol.byId.get(18002).rsp, repeated.find((packet) => packet.id === 18002).payload)
                .rewards,
            [],
        )
        const stable = prepareBattlePass(f.tables, f.state(), f.now).ledger
        assert.deepEqual([stable.level, stable.exp], progress)
        buy(1)
        assert.equal(rawCount(f.state()), 20001, 'accepted spending is retained above the current task target')
        assert.equal(task().curr_count, 20000)
    } finally {
        f?.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
