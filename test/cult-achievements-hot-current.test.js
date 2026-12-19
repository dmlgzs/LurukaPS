import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { spendGrowupMoney, gainGrowupMoney } from '../src/growup-finance.js'
import { ErrorCode } from '../src/error-codes.js'
import { committedPlayer } from './helpers/committed-player.js'
import sample from './fixtures/growup60002-official-20261219.json' with { type: 'json' }

test('LOCAL16044 counts only new accepted event shortfalls, while16045 requires two current-run SSS attributes;9900/9902 retain terminal results', () => {
    const f = qualifiedGrowupFixture('cult-hot-achievements'),
        entry = () => f.state().achievements.entries
    const change = (action) =>
        f.store.transact(f.session.id, 0, (s) => {
            const e = s.activities[60002],
                g = f.game.activities.growup.ensure(e, 60002)
            action(e, g, f.game.activities.growup)
        })
    try {
        assert.throws(() => f.call('AchievementReward', { u32: 4040010 }), { code: ErrorCode.AchievementIsRunning })
        change((e, g, system) => {
            e.growupFinance.data.cur_liability = 9999 // Old debt and scheduled bills are not a new spend receipt.
            e.growupFinance.data.cur_money = 1
            spendGrowupMoney(system, g, 60002, 2000, 2)
        })
        assert.throws(() => f.call('AchievementReward', { u32: 4040010 }), { code: ErrorCode.AchievementIsRunning })
        assert.equal(f.state().activities[60002].growupAchievementProgress.debt_spent, 1999)
        const observation = sample.liability[1]
        change((e, g) => {
            // Trusted pending event checkpoint; exercise its actual10411
            // selection with499 cash, so the authored500 cost borrows one.
            Object.assign(g, {
                cur_stage: observation.stage,
                cur_growup_stage: observation.day,
                action_count: observation.actionCount,
                cur_growup_trail_stage: 0,
                cur_cost_expedition_count: 3,
                cur_event_data: structuredClone(observation.currentEvent),
                event_datas: structuredClone(observation.events),
                growup_train_attr: structuredClone(observation.attrs),
                growup_stamina: structuredClone(observation.stamina),
                growup_mood: structuredClone(observation.mood),
            })
            e.growupFinance.data.cur_money = 499
            Object.assign(e.growupRuntime, {
                eventsPreparedDay: observation.day,
                eventsDay: observation.day,
                cycle: `${g.guid}:${g.cur_stage}:${g.cur_growup_stage}:${g.action_count}`,
            })
        })
        const eventBefore = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(10400).rsp) throw Error('debt-event-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpEventSelectReq', observation.request), /debt-event-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), eventBefore)
        f.call('ActivityGrowUpEventSelectReq', observation.request)
        assert.equal(f.state().activities[60002].growupAchievementProgress.debt_spent, 2000)
        change((e, g, system) => {
            gainGrowupMoney(system, g, 60002, 20000)
        })
        const before = structuredClone(f.state())
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9902).rsp) throw Error('new-achievement-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('AchievementReward', { u32: 4040010 }), /new-achievement-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        f.call('AchievementReward', { u32: 4040010 })
        assert(entry()[4040010].claimed)
        const grade = f.tables
            .get('game_events_cul_attrRate')
            .find((r) => r.eventid === 60002 && r.ratingText === 'SSS')
        change((e, g) => {
            delete g.cur_event_data
            g.growup_train_attr.forEach((r, i) => {
                r.attr_value = i === 0 ? grade.needAttr : i === 1 ? grade.needAttr - 1 : 0
            })
            // Historical/archived attributes cannot complete this current-run rule.
            g.end_data.complete_end = [
                {
                    id: 201,
                    top_rating: '1',
                    attrs: g.growup_train_attr.map((r) => ({ ...r, attr_value: grade.needAttr })),
                },
            ]
        })
        assert.throws(() => f.call('AchievementReward', { u32: 4040011 }), { code: ErrorCode.AchievementIsRunning })
        f.game.rng = (max) => max - 1
        const trained = f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 2 })
        assert(
            trained.some((p) => p.id === 9900),
            'crossing the table threshold must synchronize the achievement',
        )
        assert(entry()[4040011].finishTime > 0)
        f.call('AchievementReward', { u32: 4040011 })
        f.call('ActivityGrowUpResetReq', { activity_id: 60002 })
        assert(entry()[4040011].claimed)
        assert.equal(f.state().activities[60002].growupAchievementProgress.debt_spent, 2000)
        f.store.flushPending()
        assert(committedPlayer(f.store, f.session.id).persisted.achievements.entries[4040011].claimed)
        f.call('EnterGame', { open_id: f.name }, {})
        assert(entry()[4040010].claimed && entry()[4040011].claimed)
    } finally {
        f.store.close()
    }
})
