import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { cultMemberScore, cultScoreWithRate } from '../src/cult-scoring.js'
import { refreshCultTrialResult } from '../src/cult-trial.js'

test('current scoring reproduces official HP-percentage, per-actor rounding and ratio-first golden observations', () => {
    const f = permanentFixture('cult-score-golden')
    try {
        const elite = f.tables.get('enemy').find((row) => row.enemyType === 2),
            waves = f.tables.get('game_events_cul_trial_wave')
        // Official20261208022645:9597 line2481=3482; line5888=4088.
        const first = cultMemberScore(
            f.tables,
            { config_id: elite.id, hp: 11590, max_hp: 12268, alive_state: 0 },
            waves.find((w) => w.Id === 3),
        )
        assert.equal(first, 82)
        assert.equal(cultScoreWithRate(3400 + first, 10000), 3482)
        const second = cultMemberScore(
            f.tables,
            { config_id: elite.id, hp: 69151, max_hp: 69810, alive_state: 0 },
            waves.find((w) => w.Id === 6),
        )
        assert.equal(second, 7)
        assert.equal(cultScoreWithRate(3400 + second, 12000), 4088)
        assert.equal(cultScoreWithRate(2750, 14000), 3849, 'official9597 line10053; multiply-first would produce3850')
        assert.equal(
            cultMemberScore(
                f.tables,
                { config_id: elite.id, hp: 0, max_hp: 12268, alive_state: 1 },
                waves.find((w) => w.Id === 3),
            ),
            1800,
        )
    } finally {
        f.store.close()
    }
})

test('10705 publishes score before elite death, deduplicates, rolls back failed encoding and settles6000 without rewriting legacy finals', () => {
    const f = permanentFixture('cult-damage-score')
    try {
        f.unlock()
        f.start()
        f.atTrial(1, 90)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.kill()
        f.kill()
        const before = f.state(),
            run = before.cultTrial,
            elite = Object.values(before.combat.entities).find(
                (e) => e.object_id === 7 && f.tables.find('enemy', e.config_id).enemyType === 2,
            ),
            request = {
                uint64_dic: [run.pets[0].guid, elite.uuid],
                battle_info: [
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            hp_change: -678,
                            dmg_inc_id: 1001,
                            verify_info: { op_time: '0' },
                        },
                    },
                ],
                base_time: String(f.game.clock() * 1000 + 123),
            }
        assert.equal(run.score, 3400)
        assert.equal(elite.max_hp, 12268, 'same current table HP as the official golden')
        const encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(9597).rsp) throw Error('cult-score-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', request), /cult-score-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const frames = f.call('BattleInfoReduce', request)
        assert.equal(f.state().cultTrial.score, 3482)
        assert.equal(f.state().cultTrial.completed_waves, 2)
        assert.equal(f.state().combat.entities[elite.uuid].hp, 11590)
        assert.equal(f.decode(frames, 'CSProtoCampaignChallengeTagsNtf').tags_list[0].tag_progress, '3482')
        assert.equal(f.decode(frames, 'CSProtoCampaignChallengeTagsNtf').tags_list[0].tag_type, 2900)
        assert.equal(f.decode(frames, 'CSProtoCampaignInfoSync').score, 3482)
        assert.deepEqual(
            f.decode(frames, 'CSProtoCampaignInfoSync').scene_datas[0].objs,
            [],
            'partial HP updates do not resend the complete enemy roster',
        )
        f.call('BattleInfoReduce', request)
        assert.equal(f.state().cultTrial.score, 3482)
        assert.equal(f.state().combat.entities[elite.uuid].hp, 11590)
        f.call('BattleInfoReduce', {
            ...request,
            battle_info: [
                { hurt_info: { ...request.battle_info[0].hurt_info, hp_change: -1000000, dmg_inc_id: 1002 } },
            ],
            base_time: String(f.game.clock() * 1000 + 124),
        })
        assert.equal(f.state().cultTrial.score, 5200, 'overkill cannot exceed the configured100% HP component')
        assert.equal(f.state().cultTrial.star_mask, 3, 'running HUD already has two threshold bits')
        f.kill()
        assert.equal(f.state().cultTrial.score, 6000)
        assert.equal(f.state().cultTrial.star, 3)
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.entities = {}
            refreshCultTrialResult(f.tables, s)
            assert.equal(s.cultTrial.score, 6000, 'compact terminal facts preserve score after cache eviction')
            delete s.cultTrial.score_model
            s.cultTrial.score = 4500
            refreshCultTrialResult(f.tables, s)
            assert.equal(s.cultTrial.score, 4500, 'do not retroactively change already settled old-model scores')
        })
    } finally {
        f.store.close()
    }
})
