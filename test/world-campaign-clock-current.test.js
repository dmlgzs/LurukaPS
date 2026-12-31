import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fixture as cultivationFixture } from './cult-archive-fixture.js'

function lastClock(f, packets) {
    const frames = packets
        .filter((p) => p.id === 9205)
        .map((p) => f.protocol.decode('cs.SCPausableClockSync', p.payload))
    return frames.findLast((value) => value.name === 'campaign')
}
// Current06028a0b: an authoritative frozen clock cannot advance just because
// the old dungeon manager is gone. Local-pause accumulation is tested by the
// actual10786/9205 path rather than assuming real-time passage unfreezes it.
const advance = (clock, nowMs, localPausedMs = 0) =>
    Number(clock.now_ms) + (clock.paused ? 0 : Math.max(0, nowMs - Number(clock.sync_time_ms) - localPausedMs))

test('world9151 restores the campaign timer and10786 reconciles pause milliseconds, stale reports and codec rollback', () => {
    const f = materialServerFixture('world-campaign-clock-current')
    try {
        const first = lastClock(f, f.call('MapLoadFinish'))
        assert(first, 'ordinary world loading must replace a stale paused campaign clock')
        assert.equal(f.tables.find('world_city', f.state().world.map_id).type, 1)
        assert.equal(first.paused, false)
        assert.equal(advance(first, Number(first.sync_time_ms) + 1000), Number(first.now_ms) + 1000)
        f.advanceMs(1234)
        const paused = lastClock(f, f.call('GamePause', { operate: true, game_time: '1800000001234' }))
        assert.equal(paused.paused, true)
        f.advanceMs(3000)
        const still = lastClock(f, f.call('MapLoadFinish'))
        assert.equal(still.now_ms, paused.now_ms)
        assert.equal(still.total_paused_ms, '3000')
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            sql = () => f.store.db.prepare('SELECT revision,state FROM players').get(),
            oldSql = sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(9205).rsp) throw Error('world-clock-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(
                () => f.call('GamePause', { operate: false, game_time: '1800000004234' }),
                /world-clock-codec/,
            )
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
            assert.deepEqual(sql(), oldSql)
        } finally {
            f.protocol.encode = encode
        }
        const resumed = lastClock(f, f.call('GamePause', { operate: false, game_time: '1800000004234' }))
        assert.equal(resumed.paused, false)
        assert.equal(resumed.now_ms, paused.now_ms)
        f.advanceMs(700)
        const stale = lastClock(f, f.call('GamePause', { operate: true, game_time: '1800000001233' }))
        assert.equal(stale.paused, false)
        assert.equal(Number(stale.now_ms), Number(resumed.now_ms) + 700)
        assert.equal(f.state().world.pause.operate, false)
        assert.equal(lastClock(f, f.login()).paused, false, 'login also initializes the timer consumer')
    } finally {
        f.close()
    }
})

test('9503 cultivation return replaces its frozen clock only in the ordinary world and keeps specialized trial clocks', () => {
    const f = cultivationFixture('world-clock-cultivation-return-current')
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.activities[60001].growup.cur_growup_trail_stage = 1
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
        })
        f.call('MapLoadFinish')
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        assert.equal(f.state().worldCampaignClock, undefined, 'world clock is retired on dungeon entry')
        assert.equal(lastClock(f, f.call('MapLoadFinish')), undefined, 'world publisher cannot overwrite a trial clock')
        f.store.transact(f.session.id, 0, (s) => {
            s.cultTrial.end_time = 1800000000
            s.cultTrial.clock_paused_ms = 3250
        })
        const end = lastClock(f, f.call('GamePause', { operate: true, game_time: '1800000000000' }))
        assert.equal(end.paused, true)
        const run = structuredClone(f.state().activities[60001].growup),
            returned = lastClock(f, f.call('CampaignQuit'))
        assert(returned)
        assert.equal(returned.paused, false)
        assert.ok(!f.state().world.pause?.operate)
        assert.ok(!f.state().heroFoodPause?.paused)
        assert.equal(returned.total_paused_ms, '0', 'a new world epoch does not import closed-trial pause totals')
        assert.equal(advance(returned, Number(returned.sync_time_ms) + 1000), Number(returned.now_ms) + 1000)
        assert.deepEqual(f.state().activities[60001].growup, run)
    } finally {
        f.store.close()
    }
})
