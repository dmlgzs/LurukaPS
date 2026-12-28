import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('current cultivation two-use food status survives rest across days and expires after exactly two actual trainings', () => {
    const f = petModelFixture('growup-status-charges-current'),
        activity = 60001,
        data = () => f.state().activities[activity].growup,
        status = () => data().growup_status.find((row) => row.status_id === 10034),
        attr = () => data().growup_train_attr.find((row) => row.attr_id === 101).attr_value,
        trainEntry = f.protocol.byName.get('CSProtoActivityGrowUpTrainReq'),
        packet = f.game.packet
    try {
        const config = f.tables.get('game_events_cul_status').find((row) => row.statusID === 10034)
        assert.equal(config.activityid, activity)
        assert.equal(config.duration, 0)
        assert.equal(config.charge, 2)
        assert.equal(
            f.tables.get('game_events_cul_effect').find((row) => row.Id === 10034).param,
            '101#6000|102#6000|103#6000|104#6000',
        )
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted activity admission, not a replay of its guide tasks.
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: activity, starting_id: 101, select_assist_char_ids: [] })
        f.store.transact(f.session.id, 0, (s) => {
            // One actually configured, offered restaurant event at the last
            // action of day1. Isolate its status from assistant modifiers.
            const g = s.activities[activity].growup
            g.assist_chars = []
            for (const option of g.train_options) option.assist_char_ids = []
            // Existing unversioned use counts are ambiguous acquisition days;
            // preserve their former expiry and a normal permanent status.
            g.growup_status = [
                { status_id: 10037, cur_duration_time: 0, cur_enable_time: 1 },
                { status_id: 10004, cur_duration_time: 999, cur_enable_time: 1 },
            ]
            g.growup_mood.mood_level = 2
            g.action_count = 2
            g.cur_cost_expedition_count = 2 // Independent admitted-event checkpoint.
            g.event_datas = [{ event_id: 1003, cur_step: 0, finish: false, duration: 999, event_option_ids: [] }]
        })
        for (const optional_id of [100300, 0, 100307, 0, 0])
            f.call('ActivityGrowUpEventSelectReq', { activity_id: activity, event_id: 1003, optional_id })
        assert.equal(data().cur_event_data, undefined)
        assert.equal(status().cur_enable_time, 0, 'current UI displays charge minus used count, not acquisition day')
        const frames = f.call('ActivityGrowUpRestReq', { activity_id: activity })
        const sync = f.protocol.byId.get(10400)
        const view = f.protocol
            .decode(sync.rsp, frames.find((x) => x.id === 10400).payload)
            .activitys.find((x) => x.id === activity).data.grow_up
        assert.equal(view.growup_status.find((x) => x.status_id === 10004).cur_duration_time, 1)
        assert.deepEqual(view.day_start_snapshot.statuses, view.growup_status)
        assert.equal(data().growup_status.find((x) => x.status_id === 10004).cur_duration_time, 998)
        assert.equal(data().cur_growup_stage, 2)
        assert.equal(status().cur_enable_time, 0, 'rest and a day rollover are not training uses')
        assert(!data().growup_status.some((row) => row.status_id === 10037), 'do not backfill ambiguous old uses')
        assert(
            data().growup_status.some((row) => row.status_id === 10004),
            'ordinary permanent status is retained',
        )
        const before = f.state(),
            beforeAttr = attr()
        let intercepted = false
        f.game.packet = function (id, ...args) {
            if (id === trainEntry.id) {
                intercepted = true
                throw new Error('charged training reply encoding failed')
            }
            return packet.call(this, id, ...args)
        }
        f.game.rng = (maximum) => maximum - 1
        const train = { activity_id: activity, train_option_id: 1 }
        assert.throws(() => f.call('ActivityGrowUpTrainReq', train), /charged training reply encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before, 'attributes, action and status use must roll back together')
        f.game.packet = packet
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(attr() - beforeAttr, 24, 'level1 base15 gains the table-defined60% once')
        assert.equal(status().cur_enable_time, 1)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(
            saved.activities[activity].growup.growup_status.find((row) => row.status_id === 10034).cur_enable_time,
            1,
        )
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(attr() - beforeAttr, 48)
        assert.equal(status(), undefined, 'the second training exhausts both uses')
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(attr() - beforeAttr, 64, 'third training uses level2 base16 with no expired modifier')
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
