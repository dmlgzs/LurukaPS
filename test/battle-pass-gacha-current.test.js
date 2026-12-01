import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { battlePassTaskModel, battlePassTaskSnapshot } from '../src/battle-pass-tasks.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { ErrorCode } from '../src/error-codes.js'

test('current season GachaNum task counts committed draws once across codec rollback, replay and cold login before one XP claim', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-bp-gacha-')),
        file = path.join(dir, 'test.sqlite'),
        name = 'current-pass-gacha'
    let f = achievementFixture(name, file)
    f.game.rng = (max) => max - 1
    const row = () =>
        battlePassTaskSnapshot(f.tables, f.state(), 1800000000).forever_task.find((row) => row.task_id === 1001305)
    try {
        const config = battlePassTaskModel(f.tables).rows.find((row) => row.id === 1001305)
        assert.equal(config.condition, '15005|0|0|40')
        assert.equal(config.supported, true)
        assert.equal(row().curr_count, 0)
        assert.throws(
            () => f.call('BattlePassGetTaskReward', { task_id: config.id }),
            (error) => error.code === ErrorCode.BattlePassTaskNotFinished,
        )
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(f.tables, state, [{ itemtype: 3, itemid: 501001, itemnum: 40 }]),
        )
        const entry = f.protocol.byName.get('CSProtoGachaDraw'),
            packet = {
                id: entry.id,
                seq: 900001,
                payload: f.protocol.encode(entry.req, { pool_id: 1001, draw_count: 10 }),
            },
            before = structuredClone(f.store.load(f.session.id)),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === entry.rsp) throw Error('gacha-ack-rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, packet), /gacha-ack-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.store.load(f.session.id), before)
        const packets = f.game.dispatch(f.session, packet)
        assert.equal(
            f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload).gacha_results.length,
            10,
        )
        assert.equal(row().curr_count, 10)
        const syncEntry = f.protocol.byId.get(18006),
            sync = packets.find((p) => p.id === syncEntry.id)
        assert(sync)
        assert.equal(
            f.protocol.decode(syncEntry.rsp, sync.payload).one_task.find((task) => task.task_id === config.id)
                .curr_count,
            10,
        )
        assert(packets.indexOf(sync) < packets.findIndex((p) => p.id === entry.id))
        f.game.dispatch(f.session, packet)
        assert.equal(row().curr_count, 10, 'replaying a committed draw cannot increment the task')
        assert.equal(f.state().gacha.history.length, 10)
        f.store.close()
        f = null
        f = achievementFixture(name, file)
        f.game.rng = (max) => max - 1
        assert.equal(row().curr_count, 10)
        for (let i = 0; i < 3; i++) f.call('GachaDraw', { pool_id: 1001, draw_count: 10 })
        assert.equal(row().curr_count, 40)
        assert.equal(row().state, 1)
        assert.equal(f.state().gacha.history.length, 40)
        const prior = prepareBattlePass(f.tables, f.state(), 1800000000).ledger,
            oldProgress = [prior.level, prior.exp],
            rewards = f.reply(f.call('BattlePassGetTaskReward', { task_id: config.id }), 18002).rewards
        assert.deepEqual(
            rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [{ itemtype: 10, itemid: 50, itemnum: 2000 }],
        )
        assert.equal(row().state, 2)
        const claimed = structuredClone(prepareBattlePass(f.tables, f.state(), 1800000000).ledger)
        assert.notDeepEqual([claimed.level, claimed.exp], oldProgress)
        assert.deepEqual(f.reply(f.call('BattlePassGetTaskReward', { task_id: config.id }), 18002).rewards, [])
        assert.deepEqual(prepareBattlePass(f.tables, f.state(), 1800000000).ledger, claimed)
    } finally {
        f?.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
