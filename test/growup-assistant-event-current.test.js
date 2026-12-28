import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { enterCultEventDay } from './cult-event-day-fixture.js'

test('current80005 admits the table-unlocked focus event with its real starting assistants and settles its options once', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growup-assistant-event-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'growup-assistant-event',
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let f = achievementFixture(name, file)
    const state = () => f.state(),
        g = () => state().activities[60001].growup,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const finishCurrentEvent = (eventId) => {
            let count = 0
            while (g().cur_event_data?.event_id === eventId) {
                assert(++count <= 16, 'one authored event must finish without looping')
                const step = f.tables
                        .get('game_events_cul_eventstep')
                        .find((row) => row.systemId === eventId && row.step === g().cur_event_data.cur_step),
                    options = String(step.option).split('|').filter(Boolean).map(Number),
                    choice = options.find(
                        (id) =>
                            id !== 999 &&
                            f.game.activities.growup.condition(
                                f.tables.get('game_events_cul_eventoption').find((row) => row.optionId === id)
                                    .unlockCondition,
                                g(),
                            ),
                    )
                assert(!options.length || choice !== undefined, 'the current step has a legal non-cancel option')
                f.call('ActivityGrowUpEventSelectReq', {
                    activity_id: 60001,
                    event_id: eventId,
                    optional_id: choice ?? 0,
                })
            }
        }
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        // Draw1000 falls within2035's actual post5 weight interval, keeping
        // other candidates in the pool rather than forcing a production result.
        f.game.rng = (max) => Math.min(max - 1, 1000)
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        assert(!g().event_datas.some((row) => row.event_id === 2035))
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted prior ending marker only qualifies the next focus. This
            // does not claim to replay the preceding full cultivation run.
            const data = s.activities[60001].growup
            assert(f.tables.get('game_events_cul_end').some((row) => row.systemId === 60001 && row.endingId === 101))
            data.end_data.complete_end = [
                { id: 101, top_rating: '0', attrs: [], chrs: [], trails: [], starting_ids: [101] },
            ]
        })
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        const before = structuredClone(state()),
            saved = disk(),
            encode = f.protocol.encode,
            request = { activity_id: 60001, starting_id: 103, select_assist_char_ids: [] }
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupTrainAssistCharData').rsp)
                throw Error('assistant-event-start-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpStartSelectReq', request), /assistant-event-start-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        f.call('ActivityGrowUpStartSelectReq', request)
        enterCultEventDay(f)
        const system = f.game.activities.growup,
            event = f.tables.get('game_events_cul_event').find((row) => row.id === 2035)
        assert.equal(event.unlockCondition, '80005#60001#104')
        assert.equal(event.randweight, 400)
        assert(
            g().assist_chars.some((row) => row.assist_char_id === 104),
            'real focus initialCharacter produced the assistant',
        )
        assert(g().unlock_events.includes(event.id), 'real starting effect12666 unlocked the event')
        // The authored fixed event2003 occupies post5 first. Complete it via
        // its real options, then finish the day's actions to refresh that grid.
        const blocker = f.tables.get('game_events_cul_event').find((row) => row.id === 2003)
        assert.equal(blocker.postype, event.postype)
        assert.equal(blocker.eventType, 2)
        assert(g().event_datas.some((row) => row.event_id === blocker.id && !row.finish))
        assert(!g().event_datas.some((row) => row.event_id === event.id))
        f.call('ActivityGrowUpEventSelectReq', { activity_id: 60001, event_id: blocker.id, optional_id: 200300 })
        finishCurrentEvent(blocker.id)
        assert.equal(g().evt_records.find((row) => row.id === blocker.id).complete_cnt, 1)
        const weighted = system.weighted
        system.weighted = function (rows, field, randomInt) {
            if (field === 'randweight' && rows.some((row) => row.id === event.id)) {
                // Day-three unlocks can change this pool. Select a real draw
                // inside2035's current interval without removing candidates.
                const index = rows.findIndex((row) => row.id === event.id)
                const draw = rows.slice(0, index).reduce((sum, row) => sum + row.randweight, 0)
                return weighted.call(this, rows, field, () => draw)
            }
            return weighted.call(this, rows, field, randomInt)
        }
        try {
            for (let i = 0; i < system.config(60001).actionCount; i++)
                f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 1 })
        } finally {
            system.weighted = weighted
        }
        assert(
            g().event_datas.some((row) => row.event_id === event.id),
            'after the authored blocker and refresh, the weighted focus event is offered',
        )
        const foreign = structuredClone(g())
        foreign.assist_chars = []
        foreign.end_data.complete_end = [{ id: 101, chrs: [{ assist_char_id: 104 }] }]
        assert.equal(system.condition(event.unlockCondition, foreign), false)
        assert.equal(system.condition('80005#60001#0', g()), false)
        const attrBefore = g().growup_train_attr.find((row) => row.attr_id === 103).attr_value,
            points = g().cur_cost_expedition_count,
            entrance = { activity_id: 60001, event_id: event.id, optional_id: 203500 }
        f.call('ActivityGrowUpEventSelectReq', entrance)
        finishCurrentEvent(event.id)
        assert.equal(g().evt_records.find((row) => row.id === event.id).complete_cnt, 1)
        assert.equal(g().cur_cost_expedition_count, points - 1)
        assert.equal(g().growup_train_attr.find((row) => row.attr_id === 103).attr_value, attrBefore + 20)
        const terminal = structuredClone(state()),
            terminalSql = disk()
        assert.throws(() => f.call('ActivityGrowUpEventSelectReq', entrance), /not offered/)
        assert.deepEqual(state(), terminal)
        assert.deepEqual(disk(), terminalSql)
        f.store.close()
        f = achievementFixture(name, file)
        assert.equal(g().evt_records.find((row) => row.id === event.id).complete_cnt, 1)
    } finally {
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
