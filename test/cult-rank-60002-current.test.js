import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { cultRankPeriod, recordCultRankResult, cultRankSnapshot } from '../src/cult-rank-progress.js'
import { ErrorCode } from '../src/error-codes.js'
import { committedPlayer } from './helpers/committed-player.js'

test('60002 accepts only new archived320 results and reuses current local competition for11861, rank rewards and4040009', () => {
    const f = qualifiedGrowupFixture('rank-60002'),
        period = cultRankPeriod(60002, f.game.clock())
    const query = () => f.call('GetRankDetail', { rank_key: { typ: 1, activity_id: 60002 } })
    const decode = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    try {
        assert(period)
        assert.throws(query, { code: ErrorCode.ActivityDataNone })
        f.store.transact(f.session.id, 0, (s) => {
            const e = s.activities[60002],
                g = e.growup
            // Trusted saved archive prerequisite, not a full training replay.
            e.growupArchive = {
                version: 1,
                archive: [
                    {
                        archive_id: 1,
                        guid: g.guid,
                        starting_id: g.cur_starting_id,
                        growup_train_attr: g.growup_train_attr.map((r) => ({ ...r, attr_value: 1200 })),
                        skill_tree_data: structuredClone(g.skill_tree_data),
                        final_score: '10302',
                    },
                ],
                trails: [],
                endless_max_score: '9999999',
                endless_max_wave: 40,
                rank_permyriad_max: 1,
            }
        })
        assert.throws(query, { code: ErrorCode.ActivityDataNone }, 'legacy best scores must not enroll an account')
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 320, archive_id: 1 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        assert.equal(f.state().cultTrial.rank_acceptance.period_key, period.period_key)
        const run = f.state().cultTrial,
            targets = Object.values(f.state().combat.entities).filter(
                (r) =>
                    run.object_ids.includes(r.object_id) &&
                    r.hp > 0 &&
                    f.state().worldObjects[run.map_id + ':' + r.object_id]?.active,
            )
        assert(targets.length)
        f.call('BattleInfoReduce', {
            uint64_dic: [run.pets[0].guid, ...targets.map((r) => r.uuid)],
            battle_info: targets.map((r, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -r.hp },
            })),
            base_time: String(f.game.clock() * 1000 + 1),
        })
        const actual = f.state().cultTrial.score
        const settlement = f.call('EndDungeonScene', { result: 4 })
        const total = actual + 10302
        const sync = decode(settlement, 10400)
        assert.deepEqual(
            sync.activitys.map((r) => r.id),
            [60002],
        )
        assert.equal(sync.confs.length, 0)
        assert(!settlement.some((p) => [10772, 10429, 10434].includes(p.id)))
        assert.equal(decode(settlement, 9505).score, total)
        assert.equal(f.state().cultTrial.battle_score, actual)
        assert.equal(f.state().cultRankProgress.periods[period.period_key].best_score, String(total))
        assert.equal(f.state().activities[60002].growupArchive.endless_max_score, '9999999')
        // A trusted accepted-result boundary supplies a ranked score without
        // replaying forty waves. No client/runtime score claim is made here.
        f.call('ReEnterCultTrial', { activity_id: 60002, trial_id: 320, archive_id: 1 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.store.transact(f.session.id, 0, (s) => {
            const accepted = { ...s.cultTrial, battle_complete: true, score: 25000 }
            assert(recordCultRankResult(f.tables, s, accepted, f.game.clock()))
            assert.equal(recordCultRankResult(f.tables, s, accepted, f.game.clock()), false)
        })
        assert.equal(decode(query(), 11861).permyriad, '10000')
        assert.throws(() => f.call('AchievementReward', { u32: 4040009 }), { code: ErrorCode.AchievementIsRunning })
        const peer = {}
        f.call('EnterGame', { open_id: 'rank-60002-peer' }, peer)
        f.store.transact(peer.id, 0, (s) => {
            s.cultRankProgress = {
                version: 1,
                periods: {
                    [period.period_key]: {
                        ...period,
                        best_score: '22000',
                        last_score: '22000',
                        last_instance: 1,
                        last_time: f.game.clock(),
                    },
                },
            }
        })
        assert.equal(
            cultRankSnapshot(f.store, f.tables, f.state(), f.session.id, 60002, f.game.clock()).qualification,
            1000,
        )
        const ranked = decode(query(), 11861)
        assert.equal(ranked.rank, '1')
        assert.equal(ranked.rank_size, '2')
        assert.equal(ranked.permyriad, '5000')
        f.call('AchievementReward', { u32: 4040009 })
        assert(f.state().achievements.entries[4040009].claimed)
        const rewards = f.tables
            .get('game_events_reward')
            .filter((r) => r.groupId === 60002 && r.finishCondition.startsWith('80008'))
        assert.equal(rewards.length, 2)
        const request = { activity_id: 60002, reward_id_list: rewards.map((r) => r.id) }
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(10405).rsp) throw Error('rank-reward-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ActivityReward', request), /rank-reward-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert(decode(f.call('ActivityReward', request), 10405).rewards.length)
        assert.deepEqual(decode(f.call('ActivityReward', request), 10405).rewards, [])
        for (const r of rewards)
            assert.equal(f.state().activities[60002].cultRankClaims[r.id].period_key, period.period_key)
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.cultRankProgress, f.state().cultRankProgress)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(decode(query(), 11861).rank_size, '2')
    } finally {
        f.store.close()
    }
})
