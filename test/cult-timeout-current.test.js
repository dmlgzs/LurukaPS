import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'

const request = { activity_id: 60001, trial_id: 101 }
function challenge(t, name) {
    const f = permanentFixture(name)
    t.after(() => f.store.close())
    let now = 1800000000375
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    f.unlock()
    f.start()
    f.atTrial(1, 248)
    f.call('EnterCultTrial', request)
    f.call('MultiCampaignPlayerLoaded')
    const run = () => f.state().cultTrial
    const limit = Number(f.tables.find('dungeon', run().dungeon_id).failCondition.match(/2901#(\d+)/)[1]) * 1000
    const move = (ms) => {
        now += ms
    }
    const tick = () => f.game.tick(f.session.id, f.session)
    const info = (packets) => f.decode(packets, 'CSProtoCampaignInfoSync')
    const pause = (operate) => f.call('GamePause', { operate, game_time: String(now) })
    const login = () => {
        const entry = f.protocol.byName.get('CSProtoEnterGame'),
            session = {}
        const packets = f.game.dispatch(session, {
            id: entry.id,
            seq: 1,
            payload: f.protocol.encode(entry.req, { open_id: name, reconnect: true }),
        })
        Object.assign(f.session, session)
        return packets
    }
    return { ...f, run, limit, move, tick, info, pause, login }
}

test('normal cultivation clock starts on 9509 and expires at the paused deadline without paying for a partial score', (t) => {
    const f = challenge(t, 'cult-timeout-clock')
    f.move(f.limit + 500)
    f.tick()
    assert.equal(f.run().status, 2)
    f.call('StartDungeonClientOk')
    f.move(1350)
    f.kill()
    const score = f.run().score
    assert(score > 0)
    const before = structuredClone(f.g())
    f.pause(true)
    f.move(f.limit + 255)
    f.tick()
    assert.equal(f.run().status, 2)
    f.pause(false)
    f.move(f.limit - 1351)
    f.tick()
    assert.equal(f.run().status, 2)
    f.move(1)
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(9505).rsp) throw Error('cult-timeout-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(f.tick, /cult-timeout-codec/)
        assert.equal(f.run().status, 2)
        assert.equal(f.run().end_time, undefined)
    } finally {
        f.protocol.encode = encode
    }
    const packets = f.tick()
    const failed = f.info(packets)
    assert.equal(failed.status, 4)
    assert.equal(failed.total_elapse_time, String(f.limit / 1000))
    assert.equal(failed.end_time - failed.real_start_time, f.limit / 1000)
    assert.equal(failed.score, score)
    assert.equal(failed.star, 0)
    assert(!packets.some((p) => p.id === 9616))
    assert(!f.run().scene_objects.some((o) => o.active && f.run().object_ids.includes(o.obj_id)))
    assert.deepEqual(f.g(), before)
    assert.throws(() => f.call('CultTrialSwitchStep', request))
    f.move(3500)
    const restored = f.info(f.login())
    assert.equal(restored.status, 4)
    assert.equal(restored.score, score)
    assert.equal(restored.total_elapse_time, failed.total_elapse_time)
    assert.equal(f.info(f.call('EndDungeonScene', { result: 3 })).status, 4)
    const next = f.info(f.call('ReEnterCultTrial', request))
    assert.equal(next.status, 2)
    assert.equal(next.score, 0)
    assert.equal(next.real_start_time, 0)
    assert.deepEqual(f.g().trails, before.trails)
})

test('a cultivation hit on the deadline cannot kill or score even before the next timer tick', (t) => {
    const f = challenge(t, 'cult-timeout-hit')
    f.call('StartDungeonClientOk')
    const hp = () => Object.values(f.state().combat.entities).map((e) => [e.uuid, e.hp])
    const before = hp()
    f.move(f.limit)
    const failed = f.info(f.kill())
    assert.equal(failed.status, 4)
    assert.equal(failed.score, 0)
    assert.deepEqual(hp(), before)
    assert.equal(f.run().completed_waves ?? 0, 0)
    assert(!f.tick().some((p) => p.id === 9505))
})
