import test from 'node:test'
import assert from 'node:assert/strict'
import { sealArenaScoreOutcome } from '../src/npc-kibo-outcome-time.js'
import { parseRewards } from '../src/rewards.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

function enter(f) {
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.ready()
}

function finishAt(f, elapsedMs) {
    f.advance(elapsedMs)
    f.store.transact(f.session.id, 0, (state) => {
        const run = state.combat.npcDuel
        run.scores[2] = 0
        state.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
    })
    const packets = f.tick()
    return {
        packets,
        result: f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync')[0],
        record: f.state().kiboDuelRecords[f.duel.id],
    }
}

test('timed NPC victory publishes seven-day wins and area level once across timer rollback and EXIT', () => {
    const f = npcArenaFixture('duel-nday-current', 1003, { layoutVersion: 5 })
    const now = f.game.clock(),
        encode = f.protocol.encode
    const targets = (snapshot) =>
        snapshot.target_infos.filter((t) => [10204, 10604].includes(t.id)).map((t) => [t.id, t.progress, t.state])
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 35
            s.tasks = []
            s.taskRecords = [106010, 106013, 106015, 108016, 106019, 206047].map((task_id) => ({
                task_id,
                count: 1,
                time: 1,
            }))
            f.game.systemUnlocks.prepare(s)
            s.activities[70001] = { opened: now - 5 * 86400, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
            s.noviceDuelVictory = { version: 1, revision: 2, counts: { '1:1': 2 } }
            s.kiboDuelAreas = { 1: { id: 1, lvl: 2, exp: 145, got_lvl_reward: [1] } }
            assert.deepEqual(targets(f.game.activities.nday(s, now)), [
                [10204, 2, 0],
                [10604, 2, 0],
            ])
        })
        enter(f)
        f.advance(90000)
        f.store.transact(f.session.id, 0, (s) => {
            const run = s.combat.npcDuel
            run.scores[2] = 0
            s.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
        })
        const before = structuredClone(f.state()),
            saved = f.sql()
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(10772).rsp) throw Error('arena-nday-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /arena-nday-codec/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), saved)
        const result = f.tick()
        const [progress] = f.decode(result, 'SCProtoNDayInfoSync')
        assert.equal(result.filter((p) => p.id === 10772).length, 1)
        assert.deepEqual(targets(progress), [
            [10204, 3, 1],
            [10604, 3, 1],
        ])
        assert.equal(f.state().noviceDuelVictory.revision, 3)
        assert.equal(f.state().kiboDuelAreas[1].lvl, 3)
        assert(f.state().activities[70001].nday_finished.includes(10204))
        f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
        const exit = f.tick()
        assert(exit.some((p) => p.id === 11806))
        assert(!exit.some((p) => p.id === 10772))
        assert.equal(f.state().noviceDuelVictory.revision, 3)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
test('10740 keeps the fastest 1003 victory while 11806 reports the current elapsed time', () => {
    const f = npcArenaFixture('duel-best-time-current', 1003)
    try {
        enter(f)
        const first = finishAt(f, 98000)
        assert.equal(first.record.success_time, '98')
        assert(first.result.is_first)
        // Consecutive official wins in 20261212003155, 012249 and 013433.
        for (const [seconds, best] of [
            [111, 98],
            [90, 90],
        ]) {
            f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
            f.tick()
            f.call('MultiCampaignRestart')
            f.ready()
            const attempt = finishAt(f, seconds * 1000)
            assert.equal(attempt.result.clearance_time, String(seconds))
            assert.equal(attempt.result.is_first, false)
            assert.equal(attempt.record.success_time, String(best))
            const packets = f.decode(attempt.packets, 'CSProtoKiboDuelGroupInfoSync')
            assert.equal(packets.flatMap((p) => p.records).find((r) => r.id === 1003).success_time, String(best))
            assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, [])
        }
    } finally {
        f.close()
    }
})

test('new10740 success_time uses proven elapsed seconds and preserves an existing legacy completion receipt', () => {
    const f = npcArenaFixture('duel-success-time-current', 1003)
    try {
        enter(f)
        const first = finishAt(f, 80134)
        assert.equal(first.result.clearance_time, '80')
        assert.equal(first.record.success_time, '80', 'official10740 uses80, not an epoch timestamp')
        const wire = f
            .decode(first.packets, 'CSProtoKiboDuelGroupInfoSync')
            .flatMap((packet) => packet.records ?? [])
            .find((record) => record.id === f.duel.id)
        assert.equal(wire.success_time, '80')

        f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
        f.tick()
        f.call('MultiCampaignRestart')
        f.ready()
        const legacy = { id: f.duel.id, star: first.record.star, success_time: '1790000000' }
        f.store.transact(f.session.id, 0, (state) => {
            state.kiboDuelRecords[f.duel.id] = structuredClone(legacy)
        })
        const repeated = finishAt(f, 12000)
        assert.equal(repeated.result.clearance_time, '12')
        assert.equal(repeated.result.is_first, false)
        assert.deepEqual(repeated.record, legacy, 'do not invent a historical duration or reopen old claims')
        const sync = (frames) =>
            f
                .decode(frames, 'CSProtoKiboDuelGroupInfoSync')
                .flatMap((p) => p.records)
                .find((r) => r.id === f.duel.id)
        assert.equal(sync(repeated.packets).success_time, '12')
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, parseRewards(f.duel.commonReward))
        assert.equal(sync(f.coldLogin()).success_time, '12')
    } finally {
        f.close()
    }
})

test('subsecond proven success keeps the nonzero completion sentinel without changing displayed elapsed time', () => {
    const f = npcArenaFixture('duel-subsecond-success-current', 1003)
    try {
        enter(f)
        const finished = finishAt(f, 134)
        assert.equal(finished.result.clearance_time, '0')
        assert.equal(finished.record.success_time, '1', 'current native/Lua interpret zero as not completed')
        assert.equal(finished.result.is_first, true)
        const record = structuredClone(finished.record),
            receipt = structuredClone(f.state().combat.npcDuel.reward_receipt)
        f.tick()
        assert.deepEqual(f.state().kiboDuelRecords[f.duel.id], record)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt, receipt)
    } finally {
        f.close()
    }
})
