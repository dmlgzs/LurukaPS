import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { battlePassSnapshot } from '../src/battle-pass.js'
import { recordBattlePassMaterialClear, recordBattlePassProgress } from '../src/battle-pass-tasks.js'
import { materialClearCatalogue } from '../src/material-clear-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('18000 restores task-specific counts and applies 18005/18006/18007 before login, then resumes real counters and XP', (t) => {
    const f = petModelFixture('battle-pass-import')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const now = 1797342616,
        weekEnd = 1797796800
    game.clock = () => now
    const task = (task_id, curr_count, state = 0, end_time = weekEnd) => ({
        task_id,
        curr_count,
        state,
        end_time: String(end_time),
    })
    const frames = f.entryPackets
        .filter((p) => ![18000, 18005, 18006, 18007].includes(p.id))
        .map((p) => {
            if (p.id !== 5001) return p
            return game.packet(5001, { ...protocol.decode(protocol.byId.get(5001).rsp, p.payload), time: now })
        })
    const info = {
        battlepass_id: 1001,
        level: 25,
        exp: 100,
        curr_week_exp: 450,
        pay_state: 1,
        is_refund: true,
        recved_free_rewards: [1],
        week_task: [task(1001204, 2), task(1001211, 2), task(1001203, 4, 0, weekEnd - 604800)],
        forever_task: [task(1001305, 40, 2, 0)],
    }
    frames.push(
        game.packet(18000, { info, week_end_time: String(weekEnd), battlepass_end_time: '1799092799' }),
        game.packet(18005, { battlepass_id: 1001, level: 25, exp: 350, curr_week_exp: 700, pay_state: 1 }),
        game.packet(18006, {
            one_task: [task(1001204, 3)],
            info: { battlepass_id: 1001, level: 25, exp: 450, curr_week_exp: 800, pay_state: 1 },
        }),
        game.packet(18006, { one_task: [task(1001204, 5, 2)], info: { battlepass_id: 2000, level: 30 } }),
        game.packet(18007, { recved_free_rewards: [1, 2, 3], recved_pay_rewards: [1] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const openId = 'restored-battle-pass'
    const { state, at, uid } = captureState({ tables, game, capture, openId, now })
    assert.equal(at, now)
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const session = {}
    const call = (name, data) => f.call(name, data, session)
    const login = call('EnterGame', { open_id: openId })
    const saved = () => structuredClone(f.store.load(session.id).state)
    const decode = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const synced = decode(login, 18000).info
    const row = (data, id) =>
        [...data.day_task, ...data.week_task, ...data.forever_task].find((task) => task.task_id === id)
    assert.deepEqual([synced.level, synced.exp, synced.curr_week_exp], [25, 450, 800])
    assert.deepEqual(synced.recved_free_rewards, [1, 2, 3])
    assert.deepEqual(synced.recved_pay_rewards, [1])
    assert.equal(synced.is_refund, true)
    assert.throws(() => call('BattlePassGetLevelReward', { level: 2, is_paid: true }), {
        code: ErrorCode.BattlePassRefund,
    })
    assert.equal(row(synced, 1001203).curr_count, 0)
    assert.equal(row(synced, 1001204).curr_count, 3)
    assert.equal(row(synced, 1001211).curr_count, 2)
    assert.deepEqual(row(synced, 1001305), task(1001305, 40, 2, 0))
    const claim = (task_id) => decode(call('BattlePassGetTaskReward', { task_id }), 18002).rewards
    assert.deepEqual(claim(1001305), [])
    assert.throws(() => claim(1001204), { code: ErrorCode.BattlePassTaskNotFinished })
    f.store.transact(session.id, 0, (s) => {
        const materials = materialClearCatalogue(tables)
        for (const id of [30101, 10101, 10101]) recordBattlePassMaterialClear(tables, s, materials.rows.get(id), now)
        recordBattlePassProgress(tables, s, 15014, 1, now)
    })
    const completed = battlePassSnapshot(tables, saved(), now).info
    assert.equal(row(completed, 1001203).curr_count, 1)
    assert.equal(row(completed, 1001204).state, 1)
    assert.equal(row(completed, 1001211).state, 1)
    assert.equal(claim(1001204)[0].itemnum, 600)
    assert.deepEqual(claim(1001204), [])
    const next = battlePassSnapshot(tables, saved(), weekEnd).info
    assert.equal(next.curr_week_exp, 0)
    assert.equal(row(next, 1001204).curr_count, 0)
    assert.equal(row(next, 1001211).curr_count, 0)
    assert.equal(row(next, 1001305).state, 2)
})
