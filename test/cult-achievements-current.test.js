import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current cultivation achievements read distinct completed endings and live SS attributes, then survive reset and login', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cult-achievements-current-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'cult-achievements-current'
    let f = achievementFixture(account, file)
    const state = () => f.state(),
        data = () => state().activities[60001].growup,
        entry = (id) => state().achievements.entries[id],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const bookGoal = f.tables.get('achievement').find((r) => r.finishCondition === '80003#60001#5'),
            rankGoal = f.tables.get('achievement').find((r) => r.id === 4040003),
            threshold = f.tables.get('game_events_cul_attrRate').find((r) => r.eventid === 60001 && r.rating === 6),
            endings = f.tables.get('game_events_cul_end').filter((r) => r.systemId === 60001)
        assert.equal(bookGoal.param, 5)
        assert.equal(rankGoal.param, threshold.rating)
        assert.equal(threshold.ratingText, 'SS')
        assert(endings.length >= bookGoal.param)
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60001].growup
            g.growup_train_attr.forEach((r) => {
                r.attr_value = r.attr_id === 101 ? threshold.needAttr - 1 : 0
            })
            g.assist_chars = []
            for (const option of g.train_options) option.assist_char_ids = []
            // A saved high attribute is not the current runtime attribute.
            g.end_data.complete_end = [
                {
                    id: endings[0].endingId,
                    top_rating: '1',
                    attrs: [{ attr_id: 101, attr_value: threshold.needAttr }],
                    chrs: [],
                    trails: [],
                },
            ]
        })
        assert.throws(() => f.call('AchievementReward', { u32: rankGoal.id }), { code: ErrorCode.AchievementIsRunning })
        assert(!entry(rankGoal.id)?.finishTime)
        // One actual successful training crosses the current configured tier.
        f.game.rng = (maximum) => (maximum === 10000 ? 9999 : 0)
        const before = state(),
            saved = disk(),
            originalEncode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9900).rsp && value.achievements?.some((r) => r.id === rankGoal.id))
                throw new Error('cult achievement encode failure')
            return originalEncode.call(this, type, value)
        }
        assert.throws(
            () => f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 1 }),
            /cult achievement encode failure/,
        )
        f.protocol.encode = originalEncode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const trained = f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 1 })
        assert(data().growup_train_attr.find((r) => r.attr_id === 101).attr_value >= threshold.needAttr)
        const sync = trained.findIndex((p) => p.id === 9900 && decode(p).achievements.some((r) => r.id === rankGoal.id))
        assert(sync >= 0 && sync < trained.findIndex((p) => p.id === 10413))
        assert.equal(entry(rankGoal.id).value, rankGoal.param)
        assert(entry(rankGoal.id).finishTime > 0)
        f.call('AchievementReward', { u32: rankGoal.id })
        assert(entry(rankGoal.id).claimed)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted previously accepted ending-book checkpoint; this test
            // does not replay five complete cultivation cycles.
            s.activities[60001].growup.end_data.complete_end = [
                ...endings
                    .slice(0, bookGoal.param)
                    .map((r) => ({ id: r.endingId, top_rating: '1', attrs: [], chrs: [], trails: [] })),
                { id: endings[0].endingId, top_rating: '1', attrs: [], chrs: [], trails: [] },
                { id: 0xffffffff, top_rating: '1', attrs: [], chrs: [], trails: [] },
            ]
        })
        const awarded = f.call('AchievementReward', { u32: bookGoal.id })
        assert.equal(
            entry(bookGoal.id).value,
            bookGoal.param,
            'duplicate and unconfigured endings do not inflate the count',
        )
        assert(entry(bookGoal.id).claimed)
        assert(awarded.some((p) => p.id === 9900))
        assert.deepEqual(f.reply(f.call('AchievementReward', { u32: bookGoal.id }), 9902).rewards, [])
        const terminals = [rankGoal.id, bookGoal.id].map((id) => structuredClone(entry(id)))
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        assert.equal(data().cur_starting_id, 0)
        assert.deepEqual([rankGoal.id, bookGoal.id].map(entry), terminals)
        f.store.close()
        f = achievementFixture(account, file)
        assert.deepEqual([rankGoal.id, bookGoal.id].map(entry), terminals)
    } finally {
        f.store.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
