import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedRepeatFixture } from './repeat-clear-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { AdminActivities } from '../src/admin-activities.js'
import { restoreCapturedRepeatTasks } from '../src/capture-repeat-event.js'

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

test('10505 import merges 10504 and 10400 receipts and carries one shared count into the next real victory', (t) => {
    const f = qualifiedRepeatFixture('captured-repeat-tasks')
    t.after(() => f.close())
    const { game, tables, protocol } = f
    const read = (packets, id) =>
        protocol.decode(protocol.byId.get(id).rsp, packets.findLast((p) => p.id === id).payload)
    const event_id = 10001,
        paid = 100010101,
        ten = 100010107,
        twenty = 100010108
    const task = (task_id, value, status = 0) => ({ event_id, task_id, value, status })
    const trace = f.login().filter((p) => ![10500, 10505].includes(p.id))
    trace.push(
        game.packet(10500, {
            finished_level_data: [
                {
                    level_id: 10101,
                    event_id,
                    public_data: { daily_count: 2, frist_pass_reward_fetched: true },
                    mode_save_data: [{ mode: 1, star_count: 7, win_count: 40, pass_time: 32 }],
                },
            ],
        }),
        game.packet(10505, { finished_task_data: [task(paid, 1, 2), task(ten, 8), task(twenty, 8)] }),
        game.packet(10504, {
            finished_task_data: [task(ten, 9), task(twenty, 9), { ...task(ten, 10, 2), event_id: 60001 }],
        }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, trace).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state } = captureState({ tables, game, capture, openId: 'repeat-imported', now: f.now() })
    const wrongPeriod = { player: state.player },
        skipped = []
    restoreCapturedRepeatTasks(
        game.activities,
        wrongPeriod,
        [
            ...capture.login,
            {
                name: 'CSProtoActivitySync',
                data: { confs: [{ activity_id: event_id, start_time: f.now() + 1 }] },
            },
        ],
        f.now(),
        skipped,
    )
    assert.equal(wrongPeriod.repeatActivityClearProgress, undefined)
    assert.ok(skipped.some((line) => line.includes('累计通关')))
    assert.ok(wrongPeriod.activities[event_id].claims.includes(paid))
    f.edit((s) => {
        s.activities = state.activities
        s.repeatEvent = state.repeatEvent
        s.repeatActivityClearProgress = state.repeatActivityClearProgress
    })
    const login = f.login()
    const entry = read(login, 10400).activitys.find((x) => x.id === event_id)
    assert.equal(entry.rewards.find((r) => r.id === paid).state, 2)
    const rows = read(login, 10505).finished_task_data
    assert.equal(rows.find((x) => x.task_id === paid).status, 2)
    assert.equal(rows.find((x) => x.task_id === ten).value, 9)
    assert.equal(rows.find((x) => x.task_id === twenty).value, 9)
    const admin = new AdminActivities({ game })
    const event = tables.find('game_events', event_id)
    assert.equal(admin.values(f.state(), event, f.now()).clears, 9)
    const points = () => f.state().player.attr_infos.attrs.find((a) => a.attr_id === 10011)?.attr_val ?? '0'
    const initial = points()
    const repeat = (id) => read(f.call('RepeatEventGetTaskReward', { u32s: [id] }), 10507)
    const ordinary = (id) => read(f.call('ActivityReward', { activity_id: event_id, reward_id_list: [id] }), 10405)
    assert.deepEqual(repeat(paid).rewards, [])
    assert.deepEqual(ordinary(paid).rewards, [])
    assert.equal(points(), initial)
    f.readyLast(10102)
    const victory = f.advance()
    const update = read(victory, 10504).finished_task_data.find((r) => r.task_id === ten)
    assert.equal(update.value, 10)
    assert.equal(update.status, 1)
    f.exit()
    const award = repeat(ten)
    assert.equal(award.rewards.find((r) => r.itemid === 10011).itemnum, 200)
    const after = points()
    f.login()
    assert.deepEqual(ordinary(ten).rewards, [])
    assert.equal(points(), after)
    assert.equal(admin.values(f.state(), event, f.now()).clears, 10)
    const copy = structuredClone(f.state())
    admin.clears(copy, event, 11, f.now())
    assert.equal(admin.values(copy, event, f.now()).clears, 11)
    admin.clears(copy, event, 2, f.now())
    assert.equal(admin.values(copy, event, f.now()).clears, 2)
})
