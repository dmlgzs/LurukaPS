import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedRepeatFixture } from './repeat-clear-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

test('10500 import retains current bonus uses and 10501 fight counts independently until the next business day', (t) => {
    const f = qualifiedRepeatFixture('captured-repeat-clocks')
    t.after(() => f.close())
    const { game, tables, protocol } = f
    const read = (packets, id) =>
        protocol.decode(protocol.byId.get(id).rsp, packets.findLast((p) => p.id === id).payload)
    const event_id = 10001,
        level_id = 10101
    const level = {
        event_id,
        level_id,
        public_data: { daily_count: 1, frist_pass_reward_fetched: true },
        mode_save_data: [
            {
                mode: 1,
                star_count: 7,
                win_count: 6,
                chest_count: 5,
                pass_time: 70,
                free_stamina_used: true,
                bonus_reward_daily_count: 5,
                bonus_reward_fetch_time: f.now() - 30,
            },
        ],
    }
    const extra_reward_data = { event_id, daily_count: 5, last_time: f.now() - 30 }
    const frames = f.login().filter((p) => p.id !== 10500)
    frames.push(
        game.packet(10500, { finished_level_data: [{ ...level, level_id: 10102 }] }),
        game.packet(10500, { finished_level_data: [level], extra_reward_data }),
        game.packet(10501, { level_data: { ...level, public_data: { ...level.public_data, daily_count: 2 } } }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state } = captureState({ tables, game, capture, openId: 'captured-repeat-copy', now: f.now() })
    f.edit((s) => {
        s.repeatEvent = state.repeatEvent
    })
    const restored = read(f.login(), 10500)
    assert.equal(restored.finished_level_data.length, 1)
    assert.equal(restored.finished_level_data[0].public_data.daily_count, 2)
    assert.equal(restored.finished_level_data[0].mode_save_data[0].free_stamina_used, true)
    assert.deepEqual(restored.extra_reward_data, extra_reward_data)
    f.win(10102)
    const before = f.state().repeatEvent
    const claim = () => f.call('StaminaBoxGet', { box_id: f.chest().id, times: 3 })
    const packets = claim()
    assert.equal(read(packets, 9974).extra_reward.rewards.find((r) => r.itemid === 10011).itemnum, 60)
    assert.equal(read(packets, 10501).extra_reward_data.daily_count, 6)
    assert.equal(read(packets, 10501).level_data.public_data.daily_count, 1)
    assert.deepEqual(read(claim(), 9974).extra_reward.rewards, [])
    assert.deepEqual(f.state().repeatEvent.events[event_id].capturedExtra, before.events[event_id].capturedExtra)
    f.exit()
    assert.equal(read(f.login(), 10500).extra_reward_data.daily_count, 6)
    f.time(game.activities.nextDayAt(f.now()))
    const next = read(f.login(), 10500)
    assert.equal(next.extra_reward_data.daily_count, 0)
    assert.ok(next.finished_level_data.every((row) => row.public_data.daily_count === 0))
    assert.equal(
        next.finished_level_data.find((r) => r.level_id === level_id).public_data.frist_pass_reward_fetched,
        true,
    )
})
