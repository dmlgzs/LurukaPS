import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { seedPlayer } from '../src/player.js'
import { cultRankModel, cultRankPeriod, cultRankSnapshot } from '../src/cult-rank-progress.js'
import * as achievements from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('current80008 achievement consumes trusted current ranking checkpoints, shares one projection and preserves its earned terminal state', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cult-rank-achievement-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'cult-rank-achievement',
        now = 1800000000,
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let f = achievementFixture(account, file)
    const state = () => f.state(),
        entry = () => state().achievements.entries[4040004],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        request = { rank_key: { typ: 1, activity_id: 60001, conf_id: 0 } }
    try {
        const period = cultRankPeriod(60001, now),
            model = cultRankModel(f.tables, 60001)
        assert.equal(model.boundary.needscore, 20000)
        assert.equal(model.boundary.predictpercent, 2000)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
            const g = f.game.activities.growup.ensure(f.game.activities.entry(s, 60001), 60001)
            g.outside_score = 999999 // An old display score is not current participation.
        })
        assert.throws(() => f.call('AchievementReward', { u32: 4040004 }), { code: ErrorCode.AchievementIsRunning })
        assert.throws(() => f.call('GetRankDetail', request), { code: ErrorCode.ActivityDataNone })
        // These are trusted already-settled current-period fixtures, not claims
        // that this test fought two 40-wave battles or migrated old best scores.
        const checkpoint = (id, score) =>
            f.store.transact(id, 0, (s) => {
                const previous = s.cultRankProgress?.periods[period.period_key]
                s.cultRankProgress = {
                    version: 1,
                    periods: {
                        [period.period_key]: {
                            ...period,
                            best_score: String(score),
                            last_score: String(score),
                            last_instance: (previous?.last_instance ?? 0) + 1,
                            last_time: now,
                        },
                    },
                }
                s.cultRankRevision = (s.cultRankRevision ?? 0) + 1
            })
        checkpoint(f.session.id, 20000)
        f.call('GetRankDetail', request)
        assert.equal(cultRankSnapshot(f.store, f.tables, state(), f.session.id, 60001, now).qualification, 2000)
        assert(!(entry()?.finishTime > 0), 'solo20% must not count as top10%')
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const peer = f.store.login('cult-rank-achievement-peer', (id, name) => seedPlayer(f.tables, id, name))
        checkpoint(peer.id, 20000)
        const { withCultRankSource, observedCultRank } = await import('../src/cult-rank-context.js')
        f.store.transact(f.session.id, 0, () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const pending = f.store.pending.get(f.session.id),
            borrowed = structuredClone(pending.state),
            saved = disk(),
            encode = f.protocol.encode
        // The selected notifier is also used by borrowed combat/tick drafts.
        assert.throws(
            () =>
                f.store.transact(
                    f.session.id,
                    0,
                    (s) =>
                        withCultRankSource(f.game.activities.cultRankReader, () =>
                            achievements.notifyCultRankAchievements({
                                state: s,
                                tables: f.tables,
                                now,
                                pushBefore() {
                                    throw Error('rank-achievement-cow')
                                },
                            }),
                        ),
                    { defer: true, fork: (base) => ({ ...base }) },
                ),
            /rank-achievement-cow/,
        )
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(pending.state, borrowed)
        assert.deepEqual(disk(), saved)
        const readBefore = structuredClone(state()),
            queryPackets = f.call('GetRankDetail', request)
        assert.deepEqual(state(), readBefore, 'ranking query retains its read-only contract')
        assert.deepEqual(disk(), saved)
        assert(!queryPackets.some((p) => p.id === 9900))
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9900).rsp) throw Error('rank-achievement-codec')
            return encode.call(this, type, value)
        }
        const before = structuredClone(state())
        try {
            assert.throws(() => f.call('ActivityGrowUpEnterReq', { activity_id: 60001 }), /rank-achievement-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.deepEqual(pending.state, borrowed)
        let scans = 0
        const project = f.store.cultRankSnapshot
        f.store.cultRankSnapshot = function (...args) {
            scans++
            return project.apply(this, args)
        }
        let packets
        try {
            packets = f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })
        } finally {
            f.store.cultRankSnapshot = project
        }
        assert.equal(scans, 1, 'activity and achievement share only this request projection')
        const notice = queryPackets.find((p) => p.id === 11861),
            rank = f.protocol.decode(f.protocol.byId.get(11861).rsp, notice.payload)
        assert.equal(rank.rank, '1')
        assert.equal(rank.rank_size, '2')
        assert.equal(rank.permyriad, '5000')
        assert(!queryPackets.some((p) => p.id === 11860), 'request-only query keeps its typed notification contract')
        assert(packets.some((p) => p.id === 9900))
        assert.equal(entry().value, 1)
        assert(entry().finishTime > 0)
        assert.equal(entry().claimed, false)
        const earned = structuredClone(entry()),
            originalScore = structuredClone(state().cultRankProgress)
        checkpoint(peer.id, 30000)
        f.call('GetRankDetail', request)
        f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })
        assert.equal(cultRankSnapshot(f.store, f.tables, state(), f.session.id, 60001, now).qualification, 2000)
        assert.deepEqual(
            entry(),
            earned,
            'ordinary achievement completion remains earned when current rank later falls',
        )
        assert.deepEqual(state().cultRankProgress, originalScore, 'rank population updates never rewrite own score')
        f.call('AchievementReward', { u32: 4040004 })
        assert(entry().claimed)
        assert.deepEqual(f.reply(f.call('AchievementReward', { u32: 4040004 }), 9902).rewards, [])
        const terminal = structuredClone(entry())
        const late = withCultRankSource(
            f.game.activities.cultRankReader,
            () => new Promise((resolve) => setTimeout(() => resolve(observedCultRank(state(), 60001, now)), 0)),
        )
        assert.equal(
            await late,
            undefined,
            'a delayed task cannot inherit an active rank reader after the request ends',
        )
        f.store.close()
        f = achievementFixture(account, file)
        assert.deepEqual(entry(), terminal)
    } finally {
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
