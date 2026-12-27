import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { recordActiveProgress } from '../src/daily-active.js'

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
