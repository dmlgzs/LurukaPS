import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { recordPlayableCompletion } from '../src/playable-completion-progress.js'

test('current scene playable achievement requires every configured identity and a real final accepted finish with atomic sync', () => {
    const f = petModelFixture('scene-playable-completion-current'),
        achievement = 3020018,
        first = 12035,
        last = 12036,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        current = () => f.state().achievements.entries[achievement],
        encode = f.protocol.encode
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer)
    try {
        const model = achievementCatalogue(f.tables),
            family = model.rows.filter((r) => r.finishCondition.startsWith('15031#'))
        assert.equal(family.length, 15)
        assert(family.every((r) => model.rules.get(r.id).supported))
        assert.equal(f.tables.find('playable', first).type, 19)
        const legacy = structuredClone(f.state())
        legacy.playableFinishes = {
            [first]: { play_id: first, map_id: 100, score: 3, reward_info: 14 },
            [last]: { play_id: last, map_id: 100, score: 3, reward_info: 14 },
        }
        legacy.achievements.entries[achievement] = { value: 1, finishTime: 0, claimed: false }
        const oldWire = achievementSnapshot(f.tables, legacy, 1800000000).achievements.find((r) => r.id === achievement)
        assert.deepEqual(oldWire.count, [0], 'mutable finish and claim caches do not backfill permanent completion')
        assert.equal(oldWire.finish_time, '0')
        legacy.achievements.entries[achievement] = { value: 1, finishTime: 1, claimed: true }
        const preserved = achievementSnapshot(f.tables, legacy, 1800000000).achievements.find(
            (r) => r.id === achievement,
        )
        assert.equal(preserved.finish_time, '1')
        assert.equal(preserved.is_reward, true)
        assert.equal(legacy.playableCompletionProgress, undefined, 'retaining a valid terminal does not create history')
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        f.store.transact(f.session.id, 0, (s) => {
            // One trusted earlier permanent finish, not a replay of the first
            // minigame. Only the remaining configured identity is played here.
            recordPlayableCompletion(f.tables, s, f.tables.find('playable', first), {
                play_id: first,
                map_id: 100,
                score: 1,
                finished_at: 1799999999,
            })
            s.achievements.entries[achievement] = { value: 1, finishTime: 0, claimed: false }
        })
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            row = f.tables
                .get('worldmap_100')
                .find((r) => r.expandId === last && f.tables.find('world_spawner', r.spawnerId)?.objectType === 101),
            pos = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        assert(row && !row.appearCond && !row.disappearCond && row.isstory === 0)
        call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
            },
        })
        const prepared = f.state(),
            elsewhere = structuredClone(prepared)
        elsewhere.playableCompletionProgress.entries['101:' + last] = {
            map_id: 101,
            play_id: last,
            type: 19,
            finished_at: 1799999999,
        }
        assert.deepEqual(
            achievementSnapshot(f.tables, elsewhere, 1800000000).achievements.find((r) => r.id === achievement).count,
            [0],
            'a historical same identity in another map cannot complete this region',
        )
        const differentType = structuredClone(prepared)
        differentType.playableCompletionProgress.entries['100:' + last] = {
            map_id: 100,
            play_id: last,
            type: 5,
            finished_at: 1799999999,
        }
        assert.deepEqual(
            achievementSnapshot(f.tables, differentType, 1800000000).achievements.find((r) => r.id === achievement)
                .count,
            [0],
            'a reclassified identity does not turn old type evidence into this type',
        )
        call('PlayableStart', { u32: last })
        call('PlayableStep', { playId: last, is_step: true, finish_step: f.tables.find('playable', last).stepMax })
        assert.equal(current().value, 0)
        assert.equal(current().finishTime, 0, 'steps alone are not the accepted permanent Finish')
        const before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('scene-playable-achievement-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('PlayableFinish', { playId: last, score: 1 }), /scene-playable-achievement-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const finish = call('PlayableFinish', { playId: last, score: 1 }),
            notice = finish
                .filter((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
                .flatMap((p) => decode(p).achievements)
                .find((r) => r.id === achievement)
        assert.deepEqual(notice.count, [1])
        assert(current().finishTime > 0)
        const permanent = structuredClone(f.state().playableCompletionProgress),
            terminal = structuredClone(current())
        call('PlayableFinish', { playId: last, score: 3 })
        assert.deepEqual(f.state().playableCompletionProgress, permanent)
        assert.deepEqual(current(), terminal)
        call('AchievementReward', { u32: achievement })
        assert.equal(current().claimed, true)
        const claimed = structuredClone(current())
        call('AchievementReward', { u32: achievement })
        assert.deepEqual(current(), claimed)
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(current(), claimed)
        assert.deepEqual(f.state().playableCompletionProgress, permanent)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
