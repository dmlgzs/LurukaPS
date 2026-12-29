import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { enterCultEventDay } from './cult-event-day-fixture.js'

test('10411 draws three book offers once, 10437 preserves them and hidden choices cannot spend money', () => {
    const f = qualifiedGrowupFixture('growup-book-offer-current')
    const request = (optional_id) => ({ activity_id: 60002, event_id: 3452, optional_id })
    const row = f.protocol.byId.get(10411)
    const select = (optional_id) => f.call('ActivityGrowUpEventSelectReq', request(optional_id))
    const options = (frames) =>
        f.protocol
            .decode(f.protocol.byId.get(10400).rsp, frames.find((p) => p.id === 10400).payload)
            .activitys.find((r) => r.id === 60002)
            .data.grow_up.event_datas.find((r) => r.event_id === 3452).event_option_ids
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const { growup: g, growupRuntime } = s.activities[60002]
            // This day's travel offers have already been populated.
            growupRuntime.eventsPreparedDay = 2
            growupRuntime.eventsDay = 2
            g.cond_accum_data = { ...g.cond_accum_data, event_step_count: 29 }
            growupRuntime.eventStepsAtStart = 29
            g.cur_growup_stage = 2
            g.cur_cost_expedition_count = 3
            g.event_datas = [
                { event_id: 3452, cur_step: 3452000, finish: false, duration: 2, event_option_ids: [3452000, 999] },
            ]
        })
        const frame = { id: row.id, seq: 41002, payload: f.protocol.encode(row.req, request(3452000)) }
        // 20261219192045 line 195. Inject draws only, never a saved offer.
        const draws = new Map([
            [400, 300],
            [300, 0],
            [200, 100],
        ])
        f.game.rng = (n) => draws.get(n) ?? 0
        const expected = [3452004, 3452001, 3452003]
        const progress = (frames) => {
            const activity = f.protocol
                .decode(f.protocol.byId.get(10400).rsp, frames.find((p) => p.id === 10400).payload)
                .activitys.find((r) => r.id === 60002)
            const reward = activity.rewards.find((r) => r.id === 600020104)
            return [activity.data.grow_up.cond_accum_data.event_step_count, reward.val, reward.state]
        }
        assert.throws(() => select(999), { code: ErrorCode.ActivityGrowUpInvalidOption })
        assert(!f.entry().growup.cur_event_data)
        const entered = f.game.dispatch(f.session, frame)
        assert.deepEqual(progress(entered), [29, 29, 0])
        const travelIds = (packets) =>
            packets.map((p) => p.id).filter((id) => [10422, 10429, 10434, 10400, 10411, 10427].includes(id))
        assert.deepEqual(options(entered), expected)
        assert(!entered.some((p) => p.id === 10422))
        f.game.rng = (n) => {
            if (n === 400 || n === 300 || n === 200) throw Error('rerolled offer')
            return 0
        }
        assert.deepEqual(options(f.game.dispatch(f.session, frame)), expected)
        assert.deepEqual(options(f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })), expected)
        const before = structuredClone(f.entry())
        assert.throws(() => select(3452002), { code: ErrorCode.ActivityGrowUpInvalidOption })
        assert.deepEqual(f.entry(), before)
        const buy = select(3452003)
        assert.deepEqual(progress(buy), [29, 29, 0])
        assert.deepEqual(travelIds(buy), [10422, 10429, 10400, 10411])
        assert.equal(f.entry().growup.cur_event_data.cur_step, 3452004)
        const next = select(0)
        assert.deepEqual(travelIds(next), [10400, 10411])
        const data = f.protocol
            .decode(f.protocol.byId.get(10400).rsp, next.find((p) => p.id === 10400).payload)
            .activitys.find((r) => r.id === 60002).data.grow_up
        assert.equal(data.cur_event_data.activity_id, 0)
        const info = f.call('ActivityGrowUpEventInfoReq', { activity_id: 60002 })
        const current = f.protocol.decode(f.protocol.byId.get(10433).rsp, info.find((p) => p.id === 10433).payload)
        assert.equal(current.activity_id, 60002)
        assert.deepEqual(current.event_option_infos, data.cur_event_data.event_option_infos)
        const reply = f.protocol.decode(row.rsp, next.find((p) => p.id === row.id).payload)
        assert.equal(reply.is_identify_success, false)
        assert.equal(reply.check_result, undefined)
        assert.equal(f.entry().growup.cur_event_data.cur_step, 3452006)
        assert.equal(f.entry().growup.cur_cost_expedition_count, 2)
        assert.deepEqual(progress(next), [29, 29, 0])
        const completed = select(0)
        assert.deepEqual(travelIds(completed), [10400, 10411])
        assert.deepEqual(progress(completed), [30, 30, 1])
        assert.deepEqual(progress(select(0)), [30, 30, 1])
        assert.equal(f.entry().growup.evt_records.find((e) => e.id === 3452).complete_cnt, 1)
        const system = f.game.activities.growup
        // Rebind the persisted copy to its private per-run baseline, as on entry.
        const currentRun = system.ensure(structuredClone(f.entry()), 60002)
        assert.equal(system.condition('80021#60002#1', currentRun, 60002), true)
        assert.equal(system.condition('80021#60002#2', currentRun, 60002), false)
        const finish = f.call('ActivityGrowUpEventFinishReq', { activity_id: 60002 })
        assert.deepEqual(travelIds(finish), [10400, 10427])
        assert.equal(f.entry().growup.cur_cost_expedition_count, 0)
        assert.deepEqual(progress(finish), [30, 30, 1])
    } finally {
        f.store.close()
    }
})

test('60001 zero-option Next samples a twelve-book step without rolling an identification check', () => {
    const f = fixture('growup-book-next')
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60001].growup
            g.cur_growup_stage = 2
            g.cur_cost_expedition_count = 2
            g.event_datas = [{ event_id: 1001, cur_step: 102, finish: false, duration: 999, event_option_ids: [] }]
            g.cur_event_data = { activity_id: 60001, event_id: 1001, cur_step: 102, event_option_infos: [] }
        })
        f.game.rng = (n) => {
            assert.notEqual(n, 6)
            return n - 1
        }
        const packets = f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: 1001, optional_id: 0 })
        assert.equal(f.decode(packets, 'CSProtoActivityGrowUpEventSelectReq').is_identify_success, false)
        assert.deepEqual(f.g().event_datas[0].event_option_ids, [100112, 100111, 100110])
        assert.equal(f.g().cur_event_data.cur_step, 103)
        f.call('ActivityGrowUpEventFinishReq', { activity_id: 60001 })
        assert.equal(f.g().cond_accum_data?.event_step_count ?? 0, 0)
        assert.equal(f.g().evt_records.length, 0)
    } finally {
        f.store.close()
    }
})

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
        assert.equal(completed.cond_accum_data.event_step_count, 1)
        assert.equal(completed.cur_cost_expedition_count, 1)
        f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: 1006, optional_id: 0 })
        assert.deepEqual(f.g(), completed, 'terminal retries preserve earned effects and do not charge again')
    } finally {
        f.store.close()
    }
})
