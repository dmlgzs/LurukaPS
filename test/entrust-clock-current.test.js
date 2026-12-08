import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'

test('normal type2 commission replaces a stale campaign mirror and counts360 seconds in the pausable client domain', () => {
    const f = materialServerFixture('normal-entrust-clock-current'),
        clock = (packets) => {
            const p = packets.find((p) => p.id === 9205)
            return p && f.protocol.decode(f.protocol.byId.get(9205).rsp, p.payload)
        },
        info = (packets) => f.reply('CampaignInfoSync', packets),
        read = (c, at) => BigInt(c.now_ms) + (c.paused ? 0n : at - BigInt(c.sync_time_ms)),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: f.store.db.prepare('SELECT revision,state FROM players').get(),
        })
    try {
        const account = f.state().player.basic_info.id
        f.store.transact(account, 0, (s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[8] = {
                entrust_id: 8,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
        })
        const entered = f.call('EnterEntrust', { entrust_id: 9 }),
            initial = clock(entered),
            config = f.catalog.get(9)
        assert.equal(config.city.type, 2)
        assert.equal(config.dungeon.failCondition.split('||')[0], '2901#360')
        assert(initial, 'a normal commission needs the same named mirror as the current timer')
        assert.equal(initial.name, 'campaign')
        assert.equal(initial.paused, false)
        assert.equal(initial.now_ms, initial.sync_time_ms, 'entry replaces any previously frozen weekly mirror')
        assert(entered.findIndex((p) => p.id === 9205) < entered.findIndex((p) => p.id === 9505))
        f.call('MultiCampaignPlayerLoadFinish')
        const stage = f.catalog.stages(9).find((s) => s.index === f.run().stage_index)
        assert.equal(stage.type, 13)
        const start = f.interact(stage.row.id),
            stamp = BigInt(info(start).real_start_time) * 1000n
        let current = clock(start),
            now = BigInt(current.sync_time_ms)
        assert.equal(
            360n - (read(current, now + 10000n) - stamp) / 1000n,
            350n,
            'the actual UI domain progresses instead of staying at6:00',
        )
        f.advanceMs(10000)
        current = clock(f.call('GamePause', { operate: true, game_time: String(now + 10000n) }))
        assert.equal(current.paused, true)
        f.advanceMs(20000)
        const reconnect = clock(f.login())
        assert.equal(reconnect.paused, true)
        assert.equal(reconnect.now_ms, current.now_ms)
        current = clock(f.call('GamePause', { operate: false, game_time: String(now + 30000n) }))
        assert.equal(current.paused, false)
        assert.equal(360n - (read(current, BigInt(current.sync_time_ms)) - stamp) / 1000n, 350n)
        f.advanceMs(5000)
        const restored = clock(f.call('MultiCampaignPlayerLoadFinish'))
        assert.equal(360n - (read(restored, BigInt(restored.sync_time_ms)) - stamp) / 1000n, 345n)
        const before = snapshot(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9205).rsp) throw Error('normal-clock-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(
                () => f.call('GamePause', { operate: true, game_time: String(now + 35000n) }),
                /normal-clock-codec/,
            )
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
    } finally {
        f.close()
    }
})
