import test from 'node:test'
import assert from 'node:assert/strict'
import { repeatClearFixture } from './repeat-clear-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('9974 shares the repeat bonus cap across levels and 10500/10501 keep the current business-day balance', () => {
    const f = repeatClearFixture('repeat-extra-current', ':memory:', {
        storeOptions: { layoutVersion: 5 },
        currentReportClock: true,
    })
    const read = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.findLast((p) => p.id === id).payload)
    const get = (times) => f.call('StaminaBoxGet', { box_id: f.chest().id, times })
    const currency = () => BigInt(f.state().player.attr_infos.attrs.find((x) => x.attr_id === 10011)?.attr_val ?? '0')
    try {
        f.edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.player.basic_info.lv = 80
            s.taskRecords.push({ task_id: 108016, count: 1, time: 1 })
        })
        f.login()
        const key = '10001:10101'
        const wins = () => f.state().repeatEvent?.levels?.[key]?.public_data?.daily_count ?? 0
        f.begin(10101)
        f.exit()
        assert.equal(wins(), 0)
        f.readyLast(10101)
        const victory = f.advance()
        assert.equal(wins(), 1, 'victory before any box')
        assert.equal(read(victory, 10501).level_data.public_data.daily_count, 1)
        assert.equal(read(victory, 10501).extra_reward_data.daily_count, 0)
        const restored = f.login()
        const snapshot = read(restored, 10500)
        assert.equal(snapshot.finished_level_data[0].public_data.daily_count, 1)
        assert.deepEqual(snapshot.extra_reward_data, read(victory, 10501).extra_reward_data)
        assert.ok(!restored.some((packet) => packet.id === 10508))
        assert.equal(wins(), 1, 'login and first pass delivery do not replay victory')
        f.win(10101)
        assert.equal(wins(), 2, 'second victory after skipping first box')
        const first = get(1)
        assert.equal(read(first, 10501).level_data.public_data.daily_count, 2)
        assert.equal(read(first, 10501).extra_reward_data.daily_count, 1)
        // Existing same-day save with five shares attributed to level one.
        f.edit((s) => {
            s.repeatEvent.levels['10001:10101'].mode_save_data[0].bonus_reward_daily_count = 5
        })
        f.win(10102)
        const before = currency()
        const packet = f.game.packet
        f.game.packet = function (name, data, ...args) {
            if (name === 'CSProtoRepeatEventLevelModify' && data.extra_reward_data?.daily_count === 6)
                throw Error('bonus-sync-rollback')
            return packet.call(this, name, data, ...args)
        }
        try {
            assert.throws(() => get(3), /bonus-sync-rollback/)
        } finally {
            f.game.packet = packet
        }
        assert.equal(currency(), before)
        assert(!f.run().chest_claimed)
        const second = get(3)
        assert.deepEqual(read(second, 10501).extra_reward_data, { event_id: 10001, daily_count: 6, last_time: f.now() })
        const level = read(second, 10501).level_data
        assert.equal(level.level_id, 10102)
        assert.equal(level.public_data.daily_count, 1, 'three shares still represent just one victory')
        assert.equal(level.public_data.frist_pass_reward_fetched, true)
        const reward = read(second, 9974)
        assert.equal(reward.extra_reward.rewards.find((x) => x.itemid === 10011).itemnum, 60)
        // Level 10102 uses base drop 1800002 (17 shards), not 10101's 15.
        assert.equal(reward.reward.rewards.find((x) => x.itemid === 10011).itemnum, 3 * 17)
        assert.equal(currency(), before + 111n)
        assert.deepEqual(read(get(3), 9974).extra_reward.rewards, [])
        f.exit()
        const dayEnd = (f.game.activities.day(f.now()) + 1) * 86400 - (8 - f.game.activities.resetHour) * 3600
        f.time(dayEnd - 1)
        const today = read(f.login(), 10500)
        assert.equal(today.extra_reward_data.daily_count, 6)
        assert.deepEqual(
            today.finished_level_data.find((r) => r.level_id === 10102),
            level,
        )
        const saved = structuredClone(f.state().repeatEvent)
        f.time(dayEnd)
        const next = read(f.login(), 10500)
        assert.equal(next.extra_reward_data.daily_count, 0)
        assert.ok(next.finished_level_data.every((row) => row.public_data.daily_count === 0))
        const projected = next.finished_level_data.find((r) => r.level_id === 10102)
        assert.equal(projected.public_data.daily_count, 0)
        assert.equal(projected.public_data.frist_pass_reward_fetched, true)
        assert.equal(projected.mode_save_data[0].bonus_reward_daily_count, 0)
        assert.equal(projected.mode_save_data[0].free_stamina_used, true)
        assert.equal(projected.mode_save_data[0].star_count, level.mode_save_data[0].star_count)
        assert.deepEqual(f.state().repeatEvent, saved)
        f.time(f.now() + 86400)
        assert.equal(read(f.login(), 10500).extra_reward_data.daily_count, 0)
    } finally {
        f.close()
    }
})
