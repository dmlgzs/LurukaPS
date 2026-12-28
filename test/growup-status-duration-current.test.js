import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('current finite cultivation status sends elapsed days without rewriting stored remaining days or extending its real effect', () => {
    const f = petModelFixture('growup-status-duration-current'),
        activity = 60001,
        data = () => f.state().activities[activity].growup,
        status = () => data().growup_status.find((row) => row.status_id === 10044),
        syncEntry = f.protocol.byName.get('CSProtoActivitySync'),
        restEntry = f.protocol.byName.get('CSProtoActivityGrowUpRestReq'),
        decode = (frame) => f.protocol.decode(f.protocol.byId.get(frame.id).rsp, frame.payload),
        view = (frames) =>
            decode(frames.find((p) => p.id === syncEntry.id)).activitys.find((row) => row.id === activity).data.grow_up,
        wireStatus = (g) => g.growup_status.find((row) => row.status_id === 10044),
        packet = f.game.packet
    try {
        const config = f.tables.get('game_events_cul_status').find((row) => row.statusID === 10044)
        assert.equal(config.activityid, activity)
        assert.equal(config.duration, 2)
        assert.equal(config.charge, 0)
        assert.equal(f.tables.get('game_events_cul_effect').find((row) => row.Id === 10044).param, '12000')
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted activity qualification, not a full guide replay.
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: activity, starting_id: 101, select_assist_char_ids: [] })
        f.store.transact(f.session.id, 0, (s) => {
            // One current offered event at the final action of day1, with
            // low courage to exercise its actual configured failure effect.
            const g = s.activities[activity].growup
            g.assist_chars = []
            for (const option of g.train_options) option.assist_char_ids = []
            g.growup_train_attr.find((row) => row.attr_id === 102).attr_value = 0
            g.growup_status = []
            g.action_count = 2
            g.cur_cost_expedition_count = 2 // Independent admitted-event checkpoint.
            g.event_datas = [{ event_id: 2009, cur_step: 0, finish: false, duration: 999, event_option_ids: [] }]
        })
        let offered
        for (const optional_id of [200900, 0, 0, 200903, 0, 0, 0])
            offered = f.call('ActivityGrowUpEventSelectReq', { activity_id: activity, event_id: 2009, optional_id })
        assert.equal(data().cur_event_data, undefined)
        assert.equal(status().cur_duration_time, 2)
        assert.equal(wireStatus(view(offered)).cur_duration_time, 0, 'UI needs elapsed0 to show both remaining days')
        const before = f.state()
        let intercepted = false
        f.game.packet = function (id, ...args) {
            if (id === restEntry.id) {
                intercepted = true
                throw new Error('finite status rest reply encoding failed')
            }
            return packet.call(this, id, ...args)
        }
        const rest = { activity_id: activity }
        assert.throws(() => f.call('ActivityGrowUpRestReq', rest), /finite status rest reply encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const nextDay = view(f.call('ActivityGrowUpRestReq', rest))
        assert.equal(data().cur_growup_stage, 2)
        assert.equal(status().cur_duration_time, 1)
        assert.equal(wireStatus(nextDay).cur_duration_time, 1)
        // 10400 starts the new day after aging, 10425 will reuse this same baseline.
        assert.equal(nextDay.day_start_snapshot.statuses.find((row) => row.status_id === 10044).cur_duration_time, 1)
        assert.deepEqual(nextDay.day_start_snapshot.statuses, nextDay.growup_status)
        const resumed = view(f.call('ActivityGrowUpEnterReq', rest))
        assert.equal(wireStatus(resumed).cur_duration_time, 1)
        assert.equal(status().cur_duration_time, 1, 'sending another snapshot must not invert saved data')
        f.game.rng = (maximum) => maximum - 1
        const train = { activity_id: activity, train_option_id: 1 },
            beforeTraining = data().growup_stamina.stamina
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(data().growup_stamina.stamina, beforeTraining - 24, 'active120% cost still uses saved lifetime')
        f.game.rng = () => 0
        f.call('ActivityGrowUpRestReq', rest)
        const expiryPackets = f.call('ActivityGrowUpRestReq', rest),
            expired = view(expiryPackets),
            dayChange = decode(
                expiryPackets.find((p) => p.id === f.protocol.byName.get('CSProtoActivityGrowUpDayChangeSync').id),
            )
        assert.equal(dayChange.snapshot.statuses.find((row) => row.status_id === 10044).cur_duration_time, 1)
        assert.deepEqual(dayChange.snapshot.statuses, nextDay.day_start_snapshot.statuses)
        assert(!expired.day_start_snapshot.statuses.some((row) => row.status_id === 10044))
        assert.equal(data().cur_growup_stage, 3)
        assert.equal(status(), undefined)
        assert.equal(wireStatus(expired), undefined)
        const afterExpiry = data().growup_stamina.stamina
        f.game.rng = (maximum) => maximum - 1
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(
            data().growup_stamina.stamina,
            afterExpiry - 20,
            'expired effect does not extend through presentation',
        )
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
