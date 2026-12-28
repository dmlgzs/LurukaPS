import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { homeOrderFixture } from './home-order-progress-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { battlePassTaskModel, battlePassTaskSnapshot } from '../src/battle-pass-tasks.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { battlePassOrderHistoryCount } from '../src/battle-pass-order-history.js'
import { ErrorCode } from '../src/error-codes.js'

test('current weekly order task restores dated receipts, counts real submissions once and resets independently of lifetime progress', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-bp-orders-')),
        file = path.join(dir, 'test.sqlite'),
        name = 'current-pass-orders'
    let f = homeOrderFixture(name, file, { now: Date.UTC(2026, 10, 3, 4) / 1000 })
    const snapshot = () => battlePassTaskSnapshot(f.tables, f.state(), f.now()),
        task = () => snapshot().week_task.find((row) => row.task_id === 1001209),
        openSlot = () => {
            let board = f.board(),
                slot = board.slots.find((row) => row.guid && !row.done)
            if (!slot) {
                f.setNow(board.end)
                board = f.board()
                slot = board.slots.find((row) => row.guid && !row.done)
            }
            assert(slot)
            return slot
        }
    try {
        const config = battlePassTaskModel(f.tables).rows.find((row) => row.id === 1001209)
        assert.equal(config.supported, true)
        assert.equal(config.condition, '15003|0|0|8')
        assert.equal(task().curr_count, 0)
        const end = snapshot().weekEnd,
            start = end - 7 * 86400,
            now = f.now()
        const source = battlePassOrderHistoryCount(
            {
                1: { id: 999999, level: 1, time: start },
                2: { id: 1, level: 1, time: now },
                3: { id: 1, level: 1, time: start - 1 },
                4: { id: 1, level: 1, time: end },
                '05': { id: 1, level: 1, time: now },
                6: { id: 1, level: 1, time: now + 1 },
            },
            start,
            end,
            now,
        )
        assert.deepEqual(source, { count: 2, invalid: 1, nextEligibleTime: now + 1 })
        f.complete(3)
        assert.equal(task().curr_count, 3)
        const slot = openSlot(),
            definition = f.tables.get('home_exchange_order').find((row) => row.orderID === slot.order_id)
        f.edit((state) => grantRewards(f.tables, state, parseRewards(definition.orderNeedMaterials)))
        // Trusted pre-patch checkpoint: the actual producer saved three dated
        // receipts, but this week's battle-pass task had no projection.
        f.edit((state) => {
            const period = prepareBattlePass(f.tables, state, f.now()).ledger.tasks.week
            period.counts[15003] = 0
            delete period.order_history_recovery
        })
        const before = structuredClone(f.store.load(f.session.id)),
            held = f.state().battlePass,
            reply = f.protocol.byName.get('CSProtoCSFinishOrder'),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === reply.rsp) throw Error('order-history-rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('CSFinishOrder', { order_guid: slot.guid }), /order-history-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.store.load(f.session.id), before)
        assert.deepEqual(held, before.state.battlePass)
        const reconnectAt = f.now()
        f.close()
        f = null
        f = homeOrderFixture(name, file, { now: reconnectAt, resume: true })
        assert.equal(task().curr_count, 3)
        f.complete(4)
        assert.equal(task().curr_count, 7)
        assert.throws(
            () => f.call('BattlePassGetTaskReward', { task_id: config.id }),
            (error) => error.code === ErrorCode.BattlePassTaskNotFinished,
        )
        const last = openSlot(),
            packets = f.submit(last),
            sync = f.protocol.byId.get(18006),
            push = packets.find((packet) => packet.id === sync.id)
        assert(push)
        assert.equal(
            f.protocol.decode(sync.rsp, push.payload).one_task.find((row) => row.task_id === config.id).curr_count,
            8,
        )
        assert(packets.indexOf(push) < packets.findIndex((packet) => packet.id === reply.id))
        assert.equal(task().state, 1)
        const activeWeeklyCap = Math.max(
            ...f.tables
                .get('activity')
                .filter((row) => row.taskType === 2 && row.finishCondition.startsWith('15003#'))
                .map((row) => row.para),
        )
        assert(activeWeeklyCap > 0 && activeWeeklyCap < config.param)
        assert.equal(
            f.state().dailyActive.week.counts[15003],
            activeWeeklyCap,
            'the activity weekly cap cannot cap independent battle-pass progress',
        )
        f.call('CSFinishOrder', { order_guid: last.guid })
        assert.equal(task().curr_count, 8)
        assert.equal(f.state().homeExchange.completedOrders, 8)
        const rewarded = f.call('BattlePassGetTaskReward', { task_id: config.id }),
            reward = f.protocol.decode(
                f.protocol.byId.get(18002).rsp,
                rewarded.find((packet) => packet.id === 18002).payload,
            )
        assert.equal(reward.rewards[0].itemnum, 800)
        assert.equal(task().state, 2)
        const after = prepareBattlePass(f.tables, f.state(), f.now()).ledger,
            progress = [after.level, after.exp]
        const again = f.call('BattlePassGetTaskReward', { task_id: config.id })
        assert.deepEqual(
            f.protocol.decode(f.protocol.byId.get(18002).rsp, again.find((packet) => packet.id === 18002).payload)
                .rewards,
            [],
        )
        assert.deepEqual(
            [
                prepareBattlePass(f.tables, f.state(), f.now()).ledger.level,
                prepareBattlePass(f.tables, f.state(), f.now()).ledger.exp,
            ],
            progress,
        )
        f.setNow(snapshot().weekEnd)
        f.board()
        assert.equal(task().curr_count, 0)
        f.call('CSFinishOrder', { order_guid: last.guid })
        assert.equal(task().curr_count, 0, 'a previous-week receipt cannot fill the new weekly task')
        assert.equal(f.state().homeExchange.completedOrders, 8)
    } finally {
        f?.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
