import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { ActivityCatalog } from '../src/activities.js'
import { activityRepeatClearRule, activityRepeatClearValue } from '../src/activity-repeat-clear.js'
import { repeatClearActivityLevels, repeatClearRule } from '../src/repeat-event-progress.js'
import { repeatClearFixture } from './repeat-clear-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('activity81000 sums configured levels within the parent start epoch and keeps BP selectors separate', () => {
    const tables = new Tables(configuration().tables),
        catalog = new ActivityCatalog(tables),
        now = 1800000000,
        event = tables.get('repeat_event_activity')[0].gameEventsId,
        levels = repeatClearActivityLevels(tables, event),
        window = catalog.window(tables.find('game_events', event), now),
        key = event + ':' + window.start_time,
        state = {
            player: { basic_info: { id: 1 } },
            repeatClearRevision: 10,
            repeatEvent: {
                levels: {
                    [event + ':' + levels[0]]: { win_count: 999, star_count: 7 },
                },
            },
        }
    assert.equal(
        activityRepeatClearValue(tables, state, [81000, 0, 0, 10], event, now),
        0,
        'legacy wins are not a new source',
    )
    state.repeatActivityClearProgress = {
        version: 1,
        owner_id: 1,
        periods: {
            [key]: {
                event_id: event,
                start_time: window.start_time,
                last_source_revision: 10,
                counts: { [levels[0]]: 5, [levels[1]]: 5 },
            },
        },
    }
    assert.equal(activityRepeatClearValue(tables, state, [81000, 0, 0, 10], event, now), 10)
    assert.equal(catalog.condition('81000|0|0|10', state, event, undefined, now), 10)
    assert.equal(repeatClearRule(tables, [81000, levels[0], 0, 10]), true)
    assert.equal(repeatClearRule(tables, [81000, 0, 0, 10]), false)
    assert.equal(activityRepeatClearRule(tables, [81000, levels[0], 0, 10], event), false)
    const old = state.repeatActivityClearProgress.periods[key]
    delete state.repeatActivityClearProgress.periods[key]
    state.repeatActivityClearProgress.periods[event + ':' + (window.start_time + 1)] = old
    assert.equal(
        activityRepeatClearValue(tables, state, [81000, 0, 0, 10], event, now),
        0,
        'another start epoch does not leak progress',
    )
    state.repeatActivityClearProgress.owner_id = 2
    const raw = structuredClone(state.repeatActivityClearProgress)
    assert.strictEqual(activityRepeatClearValue(tables, state, [81000, 0, 0, 10], event, now), null)
    assert.deepEqual(state.repeatActivityClearProgress, raw)
})

test('current v5 actual wins across two repeat levels publish and persist81000, roll back final death and claim once', () => {
    const name = 'activity-repeat-clear-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/activity-repeat-clear-', import.meta.url))),
        file = directory + '/private.sqlite',
        options = { storeOptions: { layoutVersion: 5 }, currentReportClock: true }
    let f = repeatClearFixture(name, file, options)
    const state = () => f.state(),
        saved = () => committedPlayer(f.store, f.id()),
        decode = (name, frames) => {
            const entry = f.protocol.byName.get('CSProto' + name)
            return f.protocol.decode(entry.rsp, frames.find((p) => p.id === entry.id).payload)
        },
        event = f.tables.get('repeat_event_activity')[0].gameEventsId,
        rewards = f.tables
            .get('game_events_reward')
            .filter((r) => r.groupId === event && String(r.finishCondition).startsWith('81000|')),
        first = rewards.find((r) => r.para === 10),
        levels = repeatClearActivityLevels(f.tables, event),
        window = f.game.activities.window(f.tables.find('game_events', event), f.now()),
        key = event + ':' + window.start_time,
        value = () => activityRepeatClearValue(f.tables, state(), [81000, 0, 0, 10], event, f.now()),
        points = () => state().player.attr_infos.attrs.find((r) => r.attr_id === 10011)?.attr_val ?? '0'
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert.equal(rewards.length, 6)
        f.edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.player.basic_info.lv = 80
            s.taskRecords.push({ task_id: 108016, count: 1, time: 1 })
            // A typed near-threshold checkpoint, never reconstructed from old
            // stars/wins: two real victories below prove sum9+1 reaches10.
            s.repeatClearRevision = 8
            s.repeatActivityClearProgress = {
                version: 1,
                owner_id: f.id(),
                periods: {
                    [key]: {
                        event_id: event,
                        start_time: window.start_time,
                        last_source_revision: 8,
                        counts: { [levels[0]]: 8 },
                    },
                },
            }
        })
        f.login()
        assert.equal(value(), 8)
        f.win(levels[0])
        assert.equal(value(), 9)
        const last = f.readyLast(levels[1])
        f.kill(last, { damage: -1 })
        assert.equal(value(), 9, 'a nonfinal HP update is not a clear')
        const before = structuredClone(state()),
            disk = saved(),
            pending = f.store.pending.get(f.id()),
            packet = f.game.packet
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoRepeatEventTaskModify') throw Error('activity-repeat-clear-codec')
            return packet.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.kill(last), /activity-repeat-clear-codec/)
        } finally {
            f.game.packet = packet
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        assert.strictEqual(f.store.pending.get(f.id()), pending)
        f.store.db.exec(
            "CREATE TRIGGER fail_repeat_activity BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'activity-repeat-clear-sql'); END",
        )
        try {
            assert.throws(() => f.kill(last), /activity-repeat-clear-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_repeat_activity')
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        const frames = f.kill(last)
        assert.equal(value(), 10)
        assert.equal(saved().persisted.repeatActivityClearProgress.periods[key].counts[levels[1]], 1)
        const task = decode('RepeatEventTaskModify', frames).finished_task_data.find((r) => r.task_id === first.id)
        assert.equal(task.value, 10)
        assert.equal(task.status, 1)
        assert(frames.some((p) => p.id === f.protocol.byName.get('CSProtoActivitySync').id))
        f.kill(last)
        assert.equal(value(), 10, 'repeated final damage does not create another victory')
        const prior = BigInt(points()),
            beforeClaim = structuredClone(state()),
            diskClaim = saved(),
            encode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoRepeatEventGetTaskReward').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === schema) throw Error('activity-repeat-claim-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('RepeatEventGetTaskReward', { u32s: [first.id] }), /activity-repeat-claim-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), beforeClaim)
        assert.deepEqual(saved(), diskClaim)
        assert(
            decode('RepeatEventGetTaskReward', f.call('RepeatEventGetTaskReward', { u32s: [first.id] })).rewards.length,
        )
        assert(BigInt(points()) > prior)
        const paid = points()
        assert.deepEqual(
            decode('ActivityReward', f.call('ActivityReward', { activity_id: event, reward_id_list: [first.id] }))
                .rewards,
            [],
        )
        assert.equal(points(), paid)
        f.close()
        f = repeatClearFixture(name, file, options)
        assert.equal(value(), 10)
        assert.equal(points(), paid)
        f.exit()
        assert.equal(value(), 10, 'quit/login never backfill or increment clear history')
    } finally {
        f.close()
    }
})
