import test from 'node:test'
import assert from 'node:assert/strict'
import { rankFixture } from './cult-rank-fixture.js'

function ready(t, name) {
    const f = rankFixture(name)
    t.after(() => f.store.close())
    let now = 1800000000375
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    f.prepare()
    f.enter()
    f.kill()
    const run = () => f.state().cultTrial
    const limit = Number(f.tables.find('dungeon', run().dungeon_id).failCondition.match(/2901#(\d+)/)[1]) * 1000
    assert.equal(run().clock_limit_ms, limit)
    assert.equal(run().completed_waves, 1)
    const total = run().score + Number(run().archive.final_score)
    const check = (packets) => {
        const s = f.state(),
            history = s.activities[60001].growupArchive
        const result = f.decode(packets, 'CSProtoCampaignInfoSync')
        assert.equal(result.status, 4)
        assert.equal(result.scene_datas[0].scene_status, 0)
        assert.deepEqual(result.scene_datas[0].win_values, [1])
        assert.deepEqual(result.scene_datas[0].objs, [])
        assert.equal(result.score, total)
        assert.equal(result.total_elapse_time, String(limit / 1000))
        assert.equal(history.endless_max_score, String(total))
        assert.equal(history.endless_max_wave, 1)
        assert.equal(s.cultRankRevision, 1)
        assert.equal(Object.values(s.cultRankProgress.periods)[0].best_score, String(total))
        assert.equal(packets.filter((p) => p.id === 9616).length, 1)
        assert(!run().scene_objects.some((o) => o.active && run().object_ids.includes(o.obj_id)))
    }
    return {
        ...f,
        run,
        limit,
        check,
        move: (ms) => (now += ms),
        tick: () => f.game.tick(f.session.id, f.session),
        pause: (operate) => f.call('GamePause', { operate, game_time: String(now) }),
    }
}
test('endless timer settles once after pause with no client end report and rolls failed 9616 back', (t) => {
    const f = ready(t, 'endless-clock')
    f.move(1000)
    f.pause(true)
    f.move(20000)
    f.pause(false)
    f.move(f.limit - 1001)
    f.tick()
    assert.equal(f.run().status, 2)
    f.move(1)
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(9616).rsp) throw Error('endless-timeout-archive')
            return encode.call(this, type, ...args)
        }
        assert.throws(f.tick, /endless-timeout-archive/)
    } finally {
        f.protocol.encode = encode
    }
    assert.equal(f.run().status, 2)
    assert.equal(f.state().cultRankProgress, undefined)
    const packets = f.tick()
    f.check(packets)
    assert.deepEqual(
        f.decode(packets, 'CSProtoActivitySync').activitys.map((r) => r.id),
        [60001],
    )
    assert(!f.tick().some((p) => p.id === 9616))
    assert(!f.call('EndDungeonScene', { result: 4 }).some((p) => p.id === 9616))
    assert.equal(f.state().cultRankRevision, 1)
})
test('endless deadline excludes the next wave even when the damage arrives before the timer tick', (t) => {
    const f = ready(t, 'endless-late-hit')
    const score = f.run().score
    f.move(f.limit)
    f.check(f.kill())
    assert.equal(f.run().completed_waves, 1)
    assert.equal(f.run().battle_score, score)
})
