import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { enterCultEventDay } from './cult-event-day-fixture.js'

test('10411/10400 keep native travel choices and client next-step resolution aligned, including legacy empty lists', () => {
    const f = fixture('growup-travel-options-current'),
        steps = f.tables.get('game_events_cul_eventstep').filter((row) => row.systemId === 1006),
        options = f.tables.get('game_events_cul_eventoption'),
        ids = (value) =>
            String(value ?? '')
                .split('|')
                .filter(Boolean)
                .map(Number),
        wire = (packets) =>
            f.decode(packets, 'CSProtoActivitySync').activitys.find((row) => row.id === 60001).data.grow_up,
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        })
    try {
        const initial = wire(f.start())
        assert.deepEqual(initial.event_datas, [])
        const settled = wire(enterCultEventDay(f))
        assert(settled.event_datas.length > 0)
        for (const event of settled.event_datas.filter((row) => !row.finish)) {
            const first = f.tables
                .get('game_events_cul_eventstep')
                .find((row) => row.systemId === event.event_id && row.isFirstStep === 1)
            assert.equal(event.cur_step, first.step)
            assert.deepEqual(event.event_option_ids, ids(first.option))
        }
        // Isolate the reported authored event, without replaying an activity chapter.
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60001].growup
            g.event_datas = [{ event_id: 1006, cur_step: 0, finish: false, duration: 999, event_option_ids: [] }]
            delete g.cur_event_data
            g.cur_cost_expedition_count = 2
        })
        let current = steps.find((row) => row.isFirstStep === 1),
            count = 0,
            completed
        while (current && count++ < 16) {
            let packets = f.call('ActivityGrowUpEnterReq', { activity_id: 60001 }),
                event = wire(packets).event_datas.find((row) => row.event_id === 1006)
            assert.equal(event.cur_step, current.step)
            assert.deepEqual(event.event_option_ids, ids(current.option))
            // Native ModuleTravelContent gets its buttons from eventOptionIds.
            const selected = event.event_option_ids.includes(100602)
                ? 100602
                : (event.event_option_ids.find((id) => id !== 999) ?? 0)
            if (selected === 100602) {
                // An old persisted active step with empty choices is repaired by
                // normal sync, without a reroll, branch rewind or effect grant.
                f.store.transact(f.session.id, 0, (s) => {
                    s.activities[60001].growup.event_datas[0].event_option_ids = []
                })
                const beforeRepair = structuredClone(f.g())
                event = wire(f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })).event_datas[0]
                assert.deepEqual(event.event_option_ids, ids(current.option))
                assert.deepEqual(f.g().growup_train_attr, beforeRepair.growup_train_attr)
                assert.deepEqual(f.g().evt_records, beforeRepair.evt_records)
                assert.equal(f.g().cur_cost_expedition_count, beforeRepair.cur_cost_expedition_count)
                const beforeInvalid = snapshot(),
                    rng = f.game.rng
                f.game.rng = () => {
                    throw Error('zero-choice must not secretly pick or roll')
                }
                assert.throws(
                    () =>
                        f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: 1006, optional_id: 0 }),
                    { code: ErrorCode.ActivityGrowUpInvalidOption },
                )
                assert.deepEqual(snapshot(), beforeInvalid)
                f.game.rng = rng
                const beforeCodec = snapshot(),
                    encode = f.protocol.encode,
                    schema = f.protocol.byName.get('CSProtoActivityGrowUpEventSelectReq').rsp
                try {
                    f.protocol.encode = function (type, ...args) {
                        if (type === schema) throw Error('travel-choice-codec')
                        return encode.call(this, type, ...args)
                    }
                    assert.throws(
                        () =>
                            f.call('ActivityGrowUpEventSelectReq', {
                                activity_id: 60001,
                                event_id: 1006,
                                optional_id: selected,
                            }),
                        /travel-choice-codec/,
                    )
                    assert.deepEqual(snapshot(), beforeCodec)
                } finally {
                    f.protocol.encode = encode
                }
            }
            packets = f.call('ActivityGrowUpEventSelectReq', {
                activity_id: 60001,
                event_id: 1006,
                optional_id: selected,
            })
            const reply = f.decode(packets, 'CSProtoActivityGrowUpEventSelectReq'),
                option = options.find((row) => row.optionId === reply.optional_id),
                // Current native OnTravelEvent resolves the next step from the
                // echoed explicit option; zero uses the current step.nextStep.
                next = reply.optional_id
                    ? reply.is_identify_success
                        ? option.nextStep
                        : option.nextStepFail
                    : current.nextStep
            assert.equal(reply.optional_id, selected)
            event = wire(packets).event_datas[0]
            if (next <= 0) {
                assert.equal(event.finish, true)
                completed = structuredClone(f.g())
                break
            }
            assert.equal(event.finish, false)
            assert.equal(event.cur_step, next)
            current = steps.find((row) => row.step === next)
            assert(current, 'the same current table resolves both client and server progression')
        }
        assert(completed, 'the client reaches the authored terminal step instead of repeatedly submitting zero')
        assert.equal(completed.evt_records.find((row) => row.id === 1006).complete_cnt, 1)
        assert.equal(completed.cur_cost_expedition_count, 1)
        f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: 1006, optional_id: 0 })
        assert.deepEqual(f.g(), completed, 'terminal retries preserve earned effects and do not charge again')
    } finally {
        f.store.close()
    }
})
