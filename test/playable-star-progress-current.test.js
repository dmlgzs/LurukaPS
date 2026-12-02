import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { journeyModel, observeJourney } from '../src/journey.js'
import { achievementCatalogue, achievementSnapshot, achievementPoints } from '../src/achievements.js'
import { playableStarRule, playableStarValue, recordPlayableCompletion } from '../src/playable-completion-progress.js'

test('current playable star goals retain accepted best grades through improved and lower replays without counting claims or raw scores as stars', () => {
    const f = petModelFixture('playable-star-progress-current')
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        state = f.state,
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        raw = (type, s = state(), facts) => playableStarValue(f.tables, s, [15030, type, 3], facts),
        finish = (id, score) => call('PlayableFinish', { playId: id, score })
    try {
        const model = journeyModel(f.tables),
            am = achievementCatalogue(f.tables),
            targets = model.targets.filter((r) => r.tokens[0] === 15030)
        assert.equal(targets.length, 8)
        assert(targets.every((r) => r.supported))
        assert([3020003, 3020004, 3020005].every((id) => am.rules.get(id).supported))
        for (const p of [
            [15030, 999999, 3],
            [15030, 2, 4],
            [15030, 0, 3],
        ])
            assert.equal(playableStarRule(f.tables, p), false)
        const legacy = structuredClone(state())
        legacy.playableFinishes = { 10077: { play_id: 10077, map_id: 100, score: 3, reward_info: 14, finished_at: 1 } }
        legacy.playableCompletionProgress = {
            version: 1,
            revision: 1,
            entries: { '100:10077': { map_id: 100, play_id: 10077, type: 2, finished_at: 1 } },
        }
        legacy.journey.targets[3070204] = { value: 1, complete: false, claimed: false }
        legacy.achievements.entries[3020005] = { value: 3, finishTime: 0, claimed: false }
        assert.equal(raw(2, legacy), 0, 'old type-only proofs and reward masks do not invent old score facts')
        observeJourney(f.tables, legacy, [15030], 1800000000)
        achievementSnapshot(f.tables, legacy, 1800000000)
        assert.deepEqual(legacy.journey.targets[3070204], { value: 0, complete: false, claimed: false })
        assert.equal(legacy.achievements.entries[3020005].value, 0)
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const ready = (id) => {
            const row = f.tables
                .get('worldmap_100')
                .find((r) => r.expandId === id && f.tables.find('world_spawner', r.spawnerId)?.objectType === 101)
            assert(row && !row.appearCond && !row.disappearCond)
            const manager = state().player.group_mgrs.find((r) => r.type === 1),
                hero = manager.groups.find((r) => r.id === manager.cur_group).control,
                v = row.position.split('|').map((n) => Math.round(Number(n) * 100))
            call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: hero, info: { pos: { x: v[0], y: v[1], z: v[2] }, angle: 0 } }],
                },
            })
            call('PlayableStart', { u32: id })
            call('PlayableStep', { playId: id, is_step: true, finish_step: f.tables.find('playable', id).stepMax })
        }
        ready(10077)
        finish(10077, 1)
        assert.equal(raw(2), 1)
        assert.equal(state().journey.targets[3070204].complete, false)
        assert.equal(state().achievements.entries[3020005].value, 1)
        const first = structuredClone(state().playableCompletionProgress)
        finish(10077, 3)
        assert.deepEqual(state().playableCompletionProgress, first, 'duplicate Finish cannot revise the accepted score')
        ready(10077)
        assert.equal(state().playableFinishes[10077], undefined)
        assert.equal(raw(2), 1)
        const before = structuredClone(state()),
            beforeDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoAchievementSync') throw Error('playable-star-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => finish(10077, 3), /playable-star-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const result = finish(10077, 3),
            journey = result.find((p) => p.id === 11880),
            achievement = result.find((p) => p.id === 9900),
            ack = f.protocol.byName.get('CSProtoPlayableFinish').id
        assert.equal(decode(journey).journey_target.find((r) => r.target_id === 3070204).target_reward_status, 1)
        assert.deepEqual(decode(achievement).achievements.find((r) => r.id === 3020005).count, [3])
        assert(result.findIndex((p) => p.id === 9400) < result.indexOf(journey))
        assert(result.indexOf(journey) < result.findIndex((p) => p.id === ack))
        assert.equal(raw(2), 3)
        assert.equal(state().playableCompletionProgress.revision, 2)
        const proof = structuredClone(state().playableCompletionProgress.entries['100:10077'])
        assert.deepEqual(proof.star_result, { stars: 3, score: 3, thresholds: [1, 2, 3], time: 1800000000 })
        ready(10077)
        finish(10077, 1)
        assert.equal(state().playableFinishes[10077].score, 1)
        assert.equal(raw(2), 3)
        assert.deepEqual(state().playableCompletionProgress.entries['100:10077'], proof)
        ready(12035)
        finish(12035, 5)
        assert.deepEqual(state().playableCompletionProgress.entries['100:12035'].star_result.thresholds, [2, 4, 6])
        assert.equal(raw(19), 2, 'five raw score reaches only two declared reward/star thresholds')
        assert.equal(state().journey.targets[3070201].complete, false)
        // Pure producer boundary, not another actual gameplay replay.
        const boundary = structuredClone(state()),
            row = f.tables.find('playable', 12035)
        recordPlayableCompletion(f.tables, boundary, row, {
            play_id: 12035,
            map_id: 100,
            score: 6,
            finished_at: 1800000001,
        })
        const facts = new Map()
        assert.equal(raw(19, boundary, facts), 3)
        assert.equal(raw(2, boundary, facts), 3)
        const points = achievementPoints(f.tables, state())
        call('AchievementReward', { u32: 3020005 })
        assert.equal(state().achievements.entries[3020005].claimed, true)
        call('AchievementReward', { u32: 3020005 })
        assert.equal(achievementPoints(f.tables, state()), points)
        const ledger = structuredClone(state().playableCompletionProgress),
            receipt = structuredClone(state().achievements.entries[3020005])
        assert.deepEqual(JSON.parse(disk().state).playableCompletionProgress, ledger)
        const noHistory = structuredClone(state())
        delete noHistory.playableCompletionProgress
        observeJourney(f.tables, noHistory, [15030], 1800000001)
        achievementSnapshot(f.tables, noHistory, 1800000001)
        assert.equal(noHistory.journey.targets[3070204].complete, true)
        assert.deepEqual(noHistory.achievements.entries[3020005], receipt)
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.equal(raw(2), 3)
        assert.equal(raw(19), 2)
        assert.deepEqual(state().playableCompletionProgress, ledger)
        assert.deepEqual(state().achievements.entries[3020005], receipt)
    } finally {
        f.store.close()
    }
})
