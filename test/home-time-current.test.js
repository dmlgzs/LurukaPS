import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { capturedHomeClock, initializeHomeClock } from '../src/home-time.js'

test('7620 anchors the home clock in 6102 without changing world time or production', () => {
    let now = 1800000000
    const name = 'home-clock-11'
    const f = achievementFixture(name, ':memory:', { now: () => now })
    const set = (home_time) => f.call('HomeSetTime', { home_time })
    const sync = (packets) =>
        f.protocol.decode(f.protocol.byId.get(6102).rsp, packets.find((p) => p.id === 6102).payload)
    try {
        const initial = sync(f.entryPackets)
        assert.equal(initial.home_time, 1501)
        assert.equal(initial.home_time_base, now)
        const prior = { home: {}, world: { world_time: 1837 } }
        initializeHomeClock(f.tables, prior, now)
        assert.deepEqual(prior.home.clock, { home_time: 1837, home_time_base: now })
        prior.world.world_time = 1
        initializeHomeClock(f.tables, prior, now + 1)
        assert.deepEqual(prior.home.clock, { home_time: 1837, home_time_base: now })
        assert.throws(() => set(1201), { code: ErrorCode.PlayerNotInHome })
        f.call('EnterHome')
        f.call('MapLoadFinish')
        const before = f.state()
        for (const value of [0, 2401]) assert.throws(() => set(value), { code: ErrorCode.ReqParamsError })
        const packets = set(1)
        assert(packets.findIndex((p) => p.id === 6102) < packets.findIndex((p) => p.id === 7620))
        const first = sync(packets)
        assert.equal(first.home_time, 1)
        assert.equal(first.home_time_base, now)
        assert.deepEqual(first.home_builds, [])
        assert.equal(f.state().world.world_time, before.world.world_time)
        assert.deepEqual(f.state().home.productionWork, before.home.productionWork)
        now += 3
        const second = sync(set(2400))
        assert.equal(second.home_time, 2400)
        assert.equal(second.home_time_base, now)
        now += 60
        const login = f.game.dispatch(
            {},
            { id: 5001, seq: 1, payload: f.protocol.encode(f.protocol.byId.get(5001).req, { open_id: name }) },
        )
        assert.deepEqual(capturedHomeClock([sync(login)]), { home_time: 2400, home_time_base: now - 60 })
        assert.deepEqual(capturedHomeClock([first, second, { home_time: 0, home_time_base: 0 }]), {
            home_time: 2400,
            home_time_base: now - 60,
        })
    } finally {
        f.store.close()
    }
})
