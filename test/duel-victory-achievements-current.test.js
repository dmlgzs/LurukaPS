import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import { achievementCatalogue } from '../src/achievements.js'
import { compileCurrentFinishCondition } from '../src/finish-condition-service.js'
import { parseRewards } from '../src/rewards.js'
import { duelVictoryValue } from '../src/novice-duel-victory.js'

test('current15015 consumes actual repeated NPC wins through the common engine and publishes atomic achievement progress', () => {
    const f = npc501Fixture('duel-victory-achievements-current'),
        ids = [5020020, 5020021, 5020022],
        read = (s) => Object.values(s.noviceDuelVictory?.counts ?? {}).reduce((n, v) => n + v, 0),
        originalEncode = f.protocol.encode
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        assert.equal(f.state().multiCampaign.arena_status, 4)
        f.store.transact(f.session.id, 0, (s) => {
            // A trusted prior cumulative-source checkpoint, not a first-clear
            // count, a forged victory packet or ten full battle replays.
            s.noviceDuelVictory = { version: 1, revision: 9, counts: { [`${f.duel.areaType}:0`]: 9 } }
            ;(s.kiboDuelRecords ??= {})[f.duel.id] = { id: f.duel.id, star: 0, success_time: '1799999000' }
            s.achievements.entries[ids[1]] = { value: 50, finishTime: 1799999000, claimed: true }
            s.achievements.entries[ids[2]] = { value: 99, finishTime: 0, claimed: false }
        })
        f.store.transact(
            f.session.id,
            0,
            (s) => {
                // Trusted final-score checkpoint after real admission and intro.
                // The current timeout producer, not a client result, proves the win.
                s.combat.npcDuel = { ...s.combat.npcDuel, scores: { 1: 1000, 2: 875 } }
            },
            { defer: true, fork: forkNpcArenaRuntime },
        )
        f.advance(Math.ceil(f.state().combat.npcDuel.end_at * 1000 - f.nowMs) + 1000)
        const borrowed = f.store.pending.get(f.session.id).state,
            borrowedImage = structuredClone(borrowed),
            before = f.state(),
            beforeSql = f.sql(),
            beforeSequences = f.sequences(),
            achievementType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let injected = false
        try {
            f.protocol.encode = function (type, value) {
                if (type === achievementType && value.achievements.some((r) => r.id === ids[0] && r.count[0] === 10)) {
                    injected = true
                    throw Error('duel-victory-achievement-codec')
                }
                return originalEncode.call(this, type, value)
            }
            assert.throws(() => f.tick(), /duel-victory-achievement-codec/)
        } finally {
            f.protocol.encode = originalEncode
        }
        assert(injected, 'a real tenth victory must publish its achievement progress immediately')
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), beforeSql)
        assert.deepEqual(f.sequences(), beforeSequences)
        assert.equal(f.store.pending.get(f.session.id).state, borrowed)
        assert.deepEqual(borrowed, borrowedImage)
        const packets = f.tick(),
            notice = packets.find((p) => p.id === 9900),
            rows = f.decode(packets, 'CSProtoAchievementSync').flatMap((p) => p.achievements),
            first = rows.find((r) => r.id === ids[0]),
            result = f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync')[0]
        assert.equal(result.result, 1)
        assert.equal(result.is_first, false, 'an already cleared entry still contributes a new match victory')
        assert.equal(read(f.state()), 10)
        assert.deepEqual(first.count, [10])
        assert(BigInt(first.finish_time) > 0n)
        assert(
            packets.indexOf(notice) <
                packets.findIndex((p) => p.id === f.protocol.byName.get('SCProtoKiboDuelArenaResultInfoSync').id),
        )
        assert.equal(f.state().achievements.entries[ids[2]].value, 10, 'correct unearned optimistic progress')
        assert.equal(f.state().achievements.entries[ids[1]].claimed, true, 'preserve completed and claimed history')
        const model = achievementCatalogue(f.tables)
        assert(ids.every((id) => model.rules.get(id).supported))
        const malformed = structuredClone(f.state())
        malformed.noviceDuelVictory.counts[`${f.duel.areaType}:0`] = -1
        assert.equal(
            duelVictoryValue(f.tables, malformed, [15015, 0, 10]),
            null,
            'invalid history is unknown, not zero or a login blocker',
        )
        assert(!compileCurrentFinishCondition(f.tables, '15015#1#10', { scope: 'achievement', target: 10 }).supported)
        f.tick()
        f.call('KiboDuelSurrender')
        assert.equal(read(f.state()), 10, 'late terminal messages do not repeat a proven victory')
        const claim = f.call('AchievementReward', { u32: ids[0] })
        assert.deepEqual(
            f.decode(claim, 'CSProtoAchievementReward')[0].rewards,
            parseRewards(model.byId.get(ids[0]).reward),
        )
        assert.equal(f.state().achievements.entries[ids[0]].claimed, true)
        assert.deepEqual(
            f.decode(f.call('AchievementReward', { u32: ids[0] }), 'CSProtoAchievementReward')[0].rewards,
            [],
        )
        f.store.flushPending()
        assert.equal(read(JSON.parse(f.sql().state)), 10)
        f.coldLogin()
        assert.equal(read(f.state()), 10)
        assert.equal(f.state().achievements.entries[ids[0]].claimed, true)
    } finally {
        f.protocol.encode = originalEncode
        f.close()
    }
})
