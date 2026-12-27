import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { recordActiveProgress } from '../src/daily-active.js'
import { battlePassTaskSnapshot, claimBattlePassTask, notifyBattlePassTasks } from '../src/battle-pass-tasks.js'
import { ErrorCode } from '../src/error-codes.js'

test('5200 and 18000 agree on the survey window and online rollover removes its task', () => {
    let now = Date.parse('2026-12-16T19:59:58Z') / 1000
    const f = achievementFixture('pass-survey-switch', ':memory:', { now: () => now })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    try {
        const times = read(f.entryPackets, 5200)[0].data_list
        const survey = times.find((r) => r.time_id === 100014)
        assert.deepEqual(survey, { time_id: 100014, start_time: '1796241600', end_time: '1797451199' })
        const initial = read(f.entryPackets, 18000)[0].info.forever_task
        assert.equal(initial.find((r) => r.task_id === 1001310).end_time, survey.end_time)
        assert.equal(initial.find((r) => r.task_id === 1001301).end_time, '0')
        assert(!initial.some((r) => r.task_id === 1001308))
        now += 2
        const packets = f.game.tick(f.session.id, f.session)
        const full = read(packets, 18000)
        assert.equal(full.length, 1)
        const current = full[0].info.forever_task
        assert(!current.some((r) => r.task_id === 1001310))
        assert.equal(current.find((r) => r.task_id === 1001308).end_time, '1799092799')
        assert(current.some((r) => r.task_id === 1001309))
        assert.deepEqual(current, battlePassTaskSnapshot(f.tables, structuredClone(f.state()), now).forever_task)
        assert(!f.game.tick(f.session.id, f.session).some((p) => p.id === 18000 || p.id === 18006))
        assert.throws(
            () => f.call('BattlePassGetTaskReward', { task_id: 1001310 }),
            (e) => e.code === ErrorCode.BattlePassTaskNotFound,
        )
    } finally {
        f.store.close()
    }
})

test('18002 and 18006 count distinct current endings in the matching event book', () => {
    const now = Date.parse('2026-12-20T00:00:00Z') / 1000
    const f = achievementFixture('pass-task-endings', ':memory:', { now })
    try {
        const state = structuredClone(f.state())
        const rows = [201, 202, 203, 204, 204, 105, 999].map((id) => ({ id }))
        state.activities[60002] = { growup: { end_data: { complete_end: rows } } }
        const pushes = []
        const c = { tables: f.tables, state, now, pushBefore: (name, data) => pushes.push([name, data]) }
        const task = () => battlePassTaskSnapshot(f.tables, state, now).forever_task.find((r) => r.task_id === 1001308)
        const claim = () => claimBattlePassTask(c, { task_id: 1001308 })
        notifyBattlePassTasks(c)
        assert.equal(task().curr_count, 4)
        assert.throws(claim, (e) => e.code === ErrorCode.BattlePassTaskNotFinished)
        pushes.length = 0
        rows[5] = { id: 205 }
        notifyBattlePassTasks(c)
        assert.equal(pushes.length, 1)
        assert.equal(pushes[0][0], 'SCProtoBattlePassBatchTaskSync')
        assert.deepEqual(
            pushes[0][1].one_task.find((r) => r.task_id === 1001308),
            { ...task(), curr_count: 5, state: 1 },
        )
        assert.equal(claim().rewards[0].itemnum, 2500)
        assert.deepEqual(claim().rewards, [])
        assert.equal(rows.at(-1).id, 999)
    } finally {
        f.store.close()
    }
})

test('online weekly reset refreshes the full pass deadline once even without a player request', () => {
    let now = Math.floor(Date.parse('2026-12-20T19:59:59Z') / 1000)
    const f = achievementFixture('pass-online-week', ':memory:', { now: () => now })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const tick = () => f.game.tick(f.session.id, f.session)
    try {
        const last = read(f.entryPackets, 18000)[0]
        assert.equal(Number(last.week_end_time), now + 1)
        f.call('BattlePassGetTaskReward', { task_id: 1001101 })
        assert(!tick().some((p) => p.id === 18000))
        now++
        const packets = tick()
        const updated = read(packets, 18000)
        assert.equal(updated.length, 1)
        assert.equal(Number(updated[0].week_end_time), now + 7 * 86400)
        assert.equal(updated[0].battlepass_end_time, last.battlepass_end_time)
        assert.equal(updated[0].info.curr_week_exp, 0)
        assert.equal(updated[0].info.exp, 300)
        assert.equal(updated[0].info.day_task.find((t) => t.task_id === 1001101).state, 1)
        assert(updated[0].info.week_task.every((t) => t.end_time === updated[0].week_end_time))
        assert(!packets.some((p) => p.id === 18006))
        assert(!tick().some((p) => p.id === 18000 || p.id === 18006))
    } finally {
        f.store.close()
    }
})

test('current 18003 returns one XP award and only changed daily, weekly and permanent tasks', () => {
    const f = achievementFixture('pass-task-batch-current')
    try {
        const goal = f.tables.find('battle_pass_task', 1001301)
        assert.equal(goal.condition, '2007|108016')
        f.completedTask(108016)
        f.store.transact(f.session.id, 0, (s) => recordActiveProgress(f.tables, s, 13109, 1, 1800000000))
        const packets = f.call('BattlePassGetAllTaskReward')
        const batches = packets.filter((p) => p.id === 18006)
        assert.equal(batches.length, 1)
        const update = f.protocol.decode(f.protocol.byId.get(18006).rsp, batches[0].payload)
        assert.deepEqual(
            update.one_task.map((t) => [t.task_id, t.curr_count, t.state]),
            [
                [1001101, 1, 2],
                [1001104, 1, 2],
                [1001210, 1, 0],
                [1001301, 1, 2],
            ],
        )
        assert.deepEqual([update.info.level, update.info.exp, update.info.curr_week_exp], [3, 500, 500])
        const reward = f.reply(packets, 18003)
        assert.equal(reward.rewards.length, 1)
        assert.equal(reward.rewards[0].itemnum, 2500)
        assert.deepEqual(f.reply(f.call('BattlePassGetAllTaskReward'), 18003).rewards, [])
    } finally {
        f.store.close()
    }
})

test('18006 sends only changed task IDs, including new deadlines, and retries a rolled-back claim', () => {
    let now = 1800000000
    const f = achievementFixture('pass-task-delta', ':memory:', { now: () => now })
    const decode = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const claim = () => f.call('BattlePassGetTaskReward', { task_id: 1001101 })
    try {
        const initial = decode(f.entryPackets, 18000)[0].info
        const login = initial.day_task.find((row) => row.task_id === 1001101)
        assert.equal(login.state, 1)
        assert(initial.week_task.length && initial.forever_task.length)
        const encode = f.protocol.encode
        const before = f.state().battlePass
        try {
            f.protocol.encode = function (type, data, ...args) {
                if (type === this.byId.get(18002).rsp && data.rewards?.length) throw Error('pass-reply-rollback')
                return encode.call(this, type, data, ...args)
            }
            assert.throws(claim, /pass-reply-rollback/)
            assert.deepEqual(f.state().battlePass, before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = claim()
        const changes = decode(packets, 18006)
        assert.equal(changes.length, 1)
        assert.deepEqual(changes[0].one_task, [{ ...login, state: 2 }])
        assert.equal(changes[0].info.exp, 300)
        assert(packets.findIndex((p) => p.id === 18006) < packets.findIndex((p) => p.id === 18002))
        const retry = claim()
        assert.deepEqual(decode(retry, 18002)[0].rewards, [])
        assert.equal(decode(retry, 18006).length, 0)
        now = Number(login.end_time)
        const next = decode(claim(), 18006)[0]
        assert.deepEqual(
            next.one_task.map((r) => r.task_id),
            initial.day_task.map((r) => r.task_id),
        )
        assert(next.one_task.every((r) => Number(r.end_time) === now + 86400))
    } finally {
        f.store.close()
    }
})
