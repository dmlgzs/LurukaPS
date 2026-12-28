import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fixture } from './cult-archive-fixture.js'

const activity = 60001
function wire(f, packets) {
    return packets
        .filter((p) => p.id === 10400)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10400).rsp, p.payload).activitys)
        .findLast((a) => a.id === activity).data.grow_up
}
function snapshot(f) {
    return {
        state: structuredClone(f.state()),
        pending: structuredClone([...f.store.pending]),
        sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
    }
}

test('current10410/10413/10412 offer travel after the table daily action budget while assistants update each action, atomically', () => {
    const f = fixture('growup-event-day-current')
    try {
        const system = f.game.activities.growup,
            weighted = system.weighted
        let assistantRolls = 0
        system.weighted = function (rows, field, random) {
            if (field === 'weight' && rows.length && Object.hasOwn(rows[0], 'option')) assistantRolls++
            return weighted.call(this, rows, field, random)
        }
        const initial = wire(f, f.start())
        assert.deepEqual(initial.event_datas, [])
        assert.equal(initial.cur_cost_expedition_count, 0, 'StateMain must not enter an empty travel phase')
        assert.equal(assistantRolls, 1)
        const maxActions = system.config(activity).actionCount
        assert.equal(maxActions, 3, 'the current official sample/table uses three actions, not a new hardcoded rule')
        for (let i = 1; i < maxActions; i++) {
            const previousRolls = assistantRolls
            const g = wire(f, f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: 1 }))
            assert.equal(g.action_count, i)
            assert.equal(g.cur_growup_stage, 1)
            assert.deepEqual(g.event_datas, [])
            assert.equal(g.cur_cost_expedition_count, 0)
            assert.equal(
                assistantRolls - previousRolls,
                f.g().assist_chars.length,
                'each current assistant is redistributed once; completion triggers may add partners',
            )
        }
        const before = snapshot(f),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (
                    type === f.protocol.byId.get(10400).rsp &&
                    value.activitys?.some((a) => a.id === activity && a.data?.grow_up?.cur_growup_stage === 2)
                )
                    throw Error('event-day-sync-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('ActivityGrowUpRestReq', { activity_id: activity }), /event-day-sync-codec/)
            assert.deepEqual(snapshot(f), before)
        } finally {
            f.protocol.encode = encode
        }
        const day = wire(f, f.call('ActivityGrowUpRestReq', { activity_id: activity }))
        assert.equal(day.cur_growup_stage, 2)
        assert.equal(day.action_count, 0)
        assert.equal(day.cur_cost_expedition_count, system.config(activity).expeditionCount)
        assert.deepEqual(
            new Set(day.event_datas.map((e) => e.event_id)),
            new Set([1001, 1002, 1003, 1005, 2003, 2006, 2014, 2020]),
        )
        for (const e of day.event_datas) {
            const first = system.eventSteps(e.event_id).find((s) => s.isFirstStep === 1)
            assert.equal(e.cur_step, first.step)
            assert.deepEqual(e.event_option_ids, String(first.option).split('|').filter(Boolean).map(Number))
        }
        const rolls = assistantRolls,
            events = structuredClone(f.g().event_datas)
        f.call('ActivityGrowUpEnterReq', { activity_id: activity })
        f.call('ActivityGrowUpEnterReq', { activity_id: activity })
        assert.equal(assistantRolls, rolls, 'reads do not redistribute assistants')
        assert.deepEqual(f.g().event_datas, events, 'reads do not regenerate this day')
        f.call('ActivityGrowUpEventSelectReq', { activity_id: activity, event_id: 1005, optional_id: 100500 })
        assert.equal(f.g().cur_event_data.cur_step, 50102)
    } finally {
        f.store.close()
    }
})

test('legacy early offers are deferred once while active choices and completed rewards survive cold login and the first daily settlement', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cult-event-day-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'cult-event-day-legacy'
    let f = fixture(name, file)
    try {
        f.start()
        f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: 1 })
        f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: 1 })
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[activity],
                g = entry.growup,
                system = f.game.activities.growup
            // Exact old producer shape: eight first-day offers, one already
            // entered and one completed. No synthetic reward is paid here.
            system.populateEvents(g, activity, () => 0)
            const active = g.event_datas.find((e) => e.event_id === 1005),
                complete = g.event_datas.find((e) => e.event_id === 1003)
            system.setEventStep(
                active,
                system.eventSteps(1005).find((step) => step.step === 50102),
            )
            complete.finish = true
            g.evt_records = [{ id: 1003, complete_cnt: 1 }]
            g.cur_event_data = {
                activity_id: activity,
                event_id: 1005,
                cur_step: 50102,
                event_option_infos: [{ optional_id: 100500, is_identify_success: true }],
            }
            g.cur_cost_expedition_count = 1
            delete entry.growupRuntime.eventScheduleVersion
            delete entry.growupRuntime.eventsPreparedDay
            entry.growupRuntime.eventsCycle = entry.growupRuntime.cycle
        })
        const original = structuredClone(f.g()),
            bag = structuredClone(f.state().player.sbag_infos)
        const migrated = wire(f, f.call('ActivityGrowUpEnterReq', { activity_id: activity }))
        assert.deepEqual(new Set(migrated.event_datas.map((e) => e.event_id)), new Set([1003, 1005]))
        assert.equal(f.g().cur_event_data.cur_step, 50102)
        assert.deepEqual(f.g().cur_event_data.event_option_infos, original.cur_event_data.event_option_infos)
        assert.equal(f.g().cur_cost_expedition_count, 1)
        assert.deepEqual(f.g().growup_train_attr, original.growup_train_attr)
        assert.deepEqual(f.g().evt_records, original.evt_records)
        const deferred = structuredClone(f.state().activities[activity].growupRuntime.deferredEvents)
        assert.equal(deferred.length, 6)
        f.store.close()
        f = fixture(name, file, true)
        f.call('ActivityGrowUpEnterReq', { activity_id: activity })
        assert.deepEqual(f.state().activities[activity].growupRuntime.deferredEvents, deferred)
        assert.equal(f.g().cur_event_data.cur_step, 50102)
        f.call('ActivityGrowUpEventSelectReq', { activity_id: activity, event_id: 1005, optional_id: 0 })
        assert.equal(f.g().cur_event_data.cur_step, 50103)
        f.call('ActivityGrowUpEventFinishReq', { activity_id: activity })
        assert.equal(f.g().cur_cost_expedition_count, 0)
        assert(!f.g().event_datas.some((e) => e.event_id === 1005), 'cancelled early event waits for settlement too')
        const result = wire(f, f.call('ActivityGrowUpRestReq', { activity_id: activity }))
        assert.equal(result.cur_growup_stage, 2)
        assert.equal(f.state().activities[activity].growupRuntime.deferredEvents, undefined)
        assert(result.event_datas.some((e) => e.event_id === 1003 && e.finish))
        assert.equal(f.g().evt_records.find((r) => r.id === 1003).complete_cnt, 1)
        for (const e of deferred)
            assert(result.event_datas.some((r) => r.event_id === e.event_id && r.duration === e.duration))
        assert.deepEqual(f.state().player.sbag_infos, bag)
        // A later legacy day must keep its existing offers, not backfill or
        // reroll missing historical opportunities during a read.
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[activity],
                g = entry.growup
            Object.assign(g, { cur_stage: 2, cur_growup_stage: 5, cur_growup_trail_stage: 1, action_count: 1 })
            delete entry.growupRuntime.eventScheduleVersion
            delete entry.growupRuntime.eventsPreparedDay
            entry.growupRuntime.cycle = `${g.guid}:2:5:1`
            entry.growupRuntime.eventsDay = 5
        })
        const later = structuredClone(f.g().event_datas)
        f.call('ActivityGrowUpEnterReq', { activity_id: activity })
        assert.deepEqual(f.g().event_datas, later)
        assert.equal(f.state().activities[activity].growupRuntime.eventsPreparedDay, 5)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('examination day delays its new offers until phase completion and then prepares the event day once', () => {
    const f = fixture('cult-event-day-phase-boundary')
    try {
        f.start()
        const system = f.game.activities.growup,
            entry = structuredClone(f.state().activities[activity]),
            g = entry.growup
        Object.assign(g, { cur_growup_stage: 3, action_count: system.config(activity).actionCount - 1 })
        entry.growupRuntime.eventsPreparedDay = 3
        assert.equal(system.advance(g, activity), true)
        system.afterAction(entry, activity, true, () => 0)
        assert.equal(g.cur_growup_stage, 4)
        assert.equal(g.cur_growup_trail_stage, 1)
        assert.deepEqual(g.event_datas, [])
        assert.equal(g.cur_cost_expedition_count, 0)
        // Isolated trusted successful-examination phase boundary, not a replay
        // of combat or a claim that its rewards were exercised here.
        g.cur_stage++
        g.cur_cost_expedition_count = system.config(activity).expeditionCount
        system.prepare(entry, activity, () => 0)
        assert(
            g.event_datas.some((e) => e.event_id === 1001),
            'a table-unconditional event is offered after the examination',
        )
        assert.equal(entry.growupRuntime.eventsPreparedDay, 4)
        const events = structuredClone(g.event_datas)
        system.prepare(entry, activity, () => {
            throw Error('day reread must not draw')
        })
        assert.deepEqual(g.event_datas, events)
    } finally {
        f.store.close()
    }
})
