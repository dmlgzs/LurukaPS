import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { battlePassTaskSnapshot, battlePassTaskModel } from '../src/battle-pass-tasks.js'
import { battlePassGachaHistoryCount, reconcileBattlePassGachaHistory } from '../src/battle-pass-gacha-history.js'

test('current season restores trusted gacha history before new draws without double counting or reopening claimed rewards', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-bp-history-')),
        file = path.join(dir, 'test.sqlite'),
        name = 'current-pass-history',
        now = 1800000000
    let f = achievementFixture(name, file)
    f.game.rng = (max) => max - 1
    const task = () =>
        battlePassTaskSnapshot(f.tables, f.state(), now).forever_task.find((row) => row.task_id === 1001305)
    try {
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(f.tables, state, [{ itemtype: 3, itemid: 501001, itemnum: 40 }]),
        )
        f.call('GachaDraw', { pool_id: 1001, draw_count: 10 })
        const history = structuredClone(f.state().gacha.history),
            season = prepareBattlePass(f.tables, f.state(), now).season,
            record = history[0],
            legacy = (id, time, other = {}) => ({ ...record, record_id: id, gacha_time: String(time), ...other })
        const source = battlePassGachaHistoryCount(
            [
                ...history,
                legacy('9007199254740993', now - 1, {
                    pool_id: 999999,
                    item: [{ item_type: 1, item_id: 999999, item_num: 9 }],
                }),
                legacy('9007199254740994', season.start - 1),
                legacy('9007199254740995', now + 1),
                structuredClone(record),
                legacy(Number.MAX_SAFE_INTEGER + 1, now),
                legacy('9007199254740996', 'invalid'),
            ],
            season.start,
            season.effectiveEnd,
            now,
        )
        assert.equal(
            source.count,
            10,
            'retired pool is one draw; outside/future/invalid/duplicate rows cannot inflate progress',
        )
        assert.equal(source.duplicateIds, 1)
        assert.equal(source.invalid, 2)
        assert.equal(source.nextEligibleTime, now + 1)
        const futureState = structuredClone(f.state()),
            futurePass = prepareBattlePass(f.tables, futureState, now)
        futureState.gacha.history = [legacy('100', now + 1)]
        futurePass.ledger.tasks.forever.counts[15005] = 0
        delete futurePass.ledger.tasks.forever.gacha_history_recovery
        const currentRows = battlePassTaskModel(f.tables).rows.filter((row) => row.teamId === season.row.taskIdForever)
        reconcileBattlePassGachaHistory(futureState, futurePass, now, currentRows)
        assert.equal(futurePass.ledger.tasks.forever.counts[15005], 0)
        reconcileBattlePassGachaHistory(futureState, futurePass, now + 1, currentRows)
        assert.equal(
            futurePass.ledger.tasks.forever.counts[15005],
            1,
            'a future record may qualify once its timestamp arrives',
        )
        assert.equal(reconcileBattlePassGachaHistory(futureState, futurePass, now + 2, currentRows), false)
        // This is the pre-patch checkpoint: real committed history exists but
        // the current task had no producer. No historical draw is fabricated.
        f.store.transact(f.session.id, 0, (state) => {
            const period = prepareBattlePass(f.tables, state, now).ledger.tasks.forever
            period.counts[15005] = 0
            delete period.gacha_history_recovery
        })
        const before = structuredClone(f.store.load(f.session.id)),
            shared = f.state().battlePass,
            draw = f.protocol.byName.get('CSProtoGachaDraw'),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === draw.rsp) throw Error('recovery-draw-rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('GachaDraw', { pool_id: 1001, draw_count: 10 }), /recovery-draw-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.store.load(f.session.id), before)
        assert.deepEqual(shared, before.state.battlePass)
        f.store.close()
        f = null
        f = achievementFixture(name, file)
        f.game.rng = (max) => max - 1
        const login = f.protocol.byId.get(18000),
            synced = f.protocol.decode(login.rsp, f.entryPackets.find((p) => p.id === login.id).payload)
        assert.equal(synced.info.forever_task.find((row) => row.task_id === 1001305).curr_count, 10)
        assert.deepEqual(f.state().gacha.history, history)
        f.call('GachaDraw', { pool_id: 1001, draw_count: 10 })
        assert.equal(task().curr_count, 20, 'new ten results cannot be both recovered and added again')
        for (let i = 0; i < 2; i++) f.call('GachaDraw', { pool_id: 1001, draw_count: 10 })
        assert.equal(task().curr_count, 40)
        f.call('BattlePassGetTaskReward', { task_id: 1001305 })
        assert.equal(task().state, 2)
        const ledger = prepareBattlePass(f.tables, f.state(), now).ledger,
            awarded = [ledger.level, ledger.exp],
            oldSource = { version: 99, source: 'retained-old-source', signature: 'older-format' }
        f.store.transact(f.session.id, 0, (state) => {
            state.gacha.history = state.gacha.history.slice(0, 5)
            prepareBattlePass(f.tables, state, now).ledger.tasks.forever.gacha_history_recovery = oldSource
        })
        assert.deepEqual(f.reply(f.call('BattlePassGetTaskReward', { task_id: 1001305 }), 18002).rewards, [])
        assert.equal(task().curr_count, 40, 'partial retained history cannot lower already confirmed progress')
        const final = prepareBattlePass(f.tables, f.state(), now).ledger
        assert.deepEqual([final.level, final.exp], awarded)
        assert.deepEqual(final.tasks.forever.gacha_history_recovery_archive, [oldSource])
        assert.equal(f.state().gacha.history.length, 5, 'recovery never repairs or rewrites the source history')
    } finally {
        f?.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
