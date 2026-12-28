import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { enterCultEventDay } from './cult-event-day-fixture.js'

test('current travel callbacks echo zero requests and acknowledge a proved terminal retry without repeating event effects', () => {
    const f = achievementFixture('growup-finished-event-current'),
        state = () => f.state(),
        g = () => state().activities[60001].growup,
        encode = f.protocol.encode,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        decode = (frames) =>
            f.protocol.decode(
                f.protocol.byName.get('CSProtoActivityGrowUpEventSelectReq').rsp,
                frames.find((row) => row.id === 10411).payload,
            ),
        request = (optional_id) => ({ activity_id: 60001, event_id: 1005, optional_id }),
        call = (optional_id) => {
            const expected = request(optional_id),
                reply = decode(f.call('ActivityGrowUpEventSelectReq', expected))
            assert.equal(reply.activity_id, expected.activity_id)
            assert.equal(reply.event_id, expected.event_id)
            assert.equal(reply.optional_id, expected.optional_id)
            return reply
        }
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.game.rng = () => 0
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        enterCultEventDay(f)
        assert(g().event_datas.some((row) => row.event_id === 1005 && !row.finish))
        call(0)
        call(100500)
        let loops = 0,
            autoObserved = false
        while (g().cur_event_data?.event_id === 1005) {
            assert(++loops <= 16)
            const step = f.tables
                    .get('game_events_cul_eventstep')
                    .find((row) => row.systemId === 1005 && row.step === g().cur_event_data.cur_step),
                options = String(step.option).split('|').filter(Boolean).map(Number)
            call(options.length ? options[0] : 0)
            if (options.length) {
                assert.equal(
                    g().cur_event_data.event_option_infos.at(-1).optional_id,
                    100501,
                    'the explicit client selection remains sealed for replay',
                )
                autoObserved = true
            }
        }
        assert(autoObserved)
        const event = g().event_datas.find((row) => row.event_id === 1005)
        assert.equal(event.finish, true)
        assert.equal(event.cur_step, 50114)
        assert.equal(g().evt_records.find((row) => row.id === 1005).complete_cnt, 1)
        const before = state(),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoActivityGrowUpEventSelectReq').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema) {
                intercepted = true
                throw Error('finished-event-ack-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('ActivityGrowUpEventSelectReq', request(0)), /finished-event-ack-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        call(0)
        call(0)
        assert.deepEqual(
            g(),
            before.activities[60001].growup,
            'late terminal callbacks do not repeat effects, costs, assistant bond or completion',
        )
        assert.deepEqual(state().player, before.player)
        assert.throws(() => f.call('ActivityGrowUpEventSelectReq', request(100500)), /not offered/)
        assert.throws(
            () => f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: 999999, optional_id: 0 }),
            /not offered/,
        )
        const entry = f.protocol.byName.get('CSProtoEnterGame')
        f.game.dispatch(
            {},
            {
                id: entry.id,
                seq: 1,
                payload: f.protocol.encode(entry.req, { open_id: 'growup-finished-event-current' }),
            },
        )
        assert.equal(g().evt_records.find((row) => row.id === 1005).complete_cnt, 1)
        assert.deepEqual(g().growup_train_attr, before.activities[60001].growup.growup_train_attr)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
