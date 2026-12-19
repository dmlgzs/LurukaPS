import test from 'node:test'
import assert from 'node:assert/strict'
import sample from './fixtures/growup60002-official-20261219.json' with { type: 'json' }
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { gainGrowupMoney } from '../src/growup-finance.js'
import { ErrorCode } from '../src/error-codes.js'
import { ReplayWindow } from '../src/replay.js'

test('official event shortfalls accumulate current debt; rest repays it before cash and REST counters without borrowing for purchases', () => {
    const f = endingRewardFixture('liability-official')
    const eventCheckpoint = (observation, first) =>
        f.store.transact(f.session.id, 0, (state) => {
            const entry = state.activities[60002],
                g = entry.growup
            Object.assign(g, {
                cur_stage: observation.stage,
                cur_growup_stage: observation.day,
                action_count: observation.actionCount,
                cur_growup_trail_stage: 0,
                cur_cost_expedition_count: 3,
                cur_event_data: structuredClone(observation.currentEvent),
                event_datas: structuredClone(observation.events),
                growup_train_attr: structuredClone(observation.attrs),
                growup_stamina: structuredClone(observation.stamina),
                growup_mood: structuredClone(observation.mood),
            })
            if (first) entry.growupFinance.data = structuredClone(observation.creditBefore)
            Object.assign(entry.growupRuntime, {
                eventsPreparedDay: observation.day,
                eventsDay: observation.day,
                cycle: `${g.guid}:${g.cur_stage}:${g.cur_growup_stage}:${g.action_count}`,
            })
        })
    try {
        f.ready()
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 311 })
        f.call('WorldPoint', { point_id: 0 })
        f.restart(203)
        f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
        f.call('EnterWorldMap', { map_id: f.game.activities.growup.config(60002).sceneID, point_id: 0 })
        for (const [index, observation] of sample.liability.slice(0, 2).entries()) {
            eventCheckpoint(observation, index === 0)
            assert.deepEqual(f.entry().growupFinance.data, observation.creditBefore)
            f.call('ActivityGrowUpEventSelectReq', observation.request)
            assert.deepEqual(f.entry().growupFinance.data, observation.creditAfter)
        }
        const rest = sample.liability[2]
        f.store.transact(f.session.id, 0, (state) => {
            const entry = state.activities[60002],
                g = entry.growup
            delete g.cur_event_data
            Object.assign(g, {
                growup_stamina: structuredClone(rest.stamina),
                action_count: rest.actionCount,
                cur_cost_expedition_count: 3,
                cond_accum_data: structuredClone(rest.countsBefore),
            })
            Object.assign(entry.growupRuntime, {
                eventsPreparedDay: rest.day,
                eventsDay: rest.day,
                cycle: `${g.guid}:${g.cur_stage}:${g.cur_growup_stage}:${g.action_count}`,
            })
        })
        const unpaid = structuredClone(f.state())
        assert.throws(
            () => f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 }),
            (error) => error.code === ErrorCode.ActivityGrowUpTrainCostError,
        )
        assert.deepEqual(f.state(), unpaid)
        assert.throws(
            () => f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: 36 }),
            (error) => error.code === ErrorCode.ActivityGrowUpShopCostError,
        )
        assert.deepEqual(f.state(), unpaid)
        const pool = f.tables
                .get('game_events_cul_rest')
                .filter(
                    (row) => row.systemId === 60002 && (row.type !== 3 || f.entry().growup.rest_interact_chance > 0),
                ),
            total = pool.reduce((n, row) => n + row.weight, 0),
            selected = pool.findIndex((row) => row.rest === 5),
            threshold = pool.slice(0, selected).reduce((n, row) => n + row.weight, 0)
        assert(selected >= 0)
        let used = false
        f.game.rng = (max) => {
            if (!used && max === total) {
                used = true
                return threshold
            }
            return max - 1
        }
        const request = f.protocol.byName.get('CSProtoActivityGrowUpRestReq'),
            frame = { id: request.id, seq: 70022, payload: f.protocol.encode(request.req, { activity_id: 60002 }) },
            before = structuredClone(f.state()),
            encode = f.protocol.encode,
            activity = f.protocol.byName.get('CSProtoActivitySync')
        f.protocol.encode = function (type, ...args) {
            if (type === activity.rsp) throw Error('current-debt-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /current-debt-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        used = false
        const packets = f.game.dispatch(f.session, frame)
        assert.equal(f.protocol.decode(request.rsp, packets.find((p) => p.id === request.id).payload).rest_id, 5)
        const credit = f.protocol.byName.get('CSProtoSyncGrowupCreditCardData')
        assert.equal(f.protocol.decode(credit.rsp, packets.find((p) => p.id === credit.id).payload).data.datas.type, 4)
        assert.deepEqual(f.entry().growupFinance.data, rest.creditAfter)
        assert.equal(
            f.entry().growup.cond_accum_data.event_money.find((row) => row.key === 4).value,
            rest.countsAfter.event_money.find((row) => row.key === 4).value,
        )
        // server.js admits each transport frame through ReplayWindow before
        // Game.dispatch. Re-entering the internal handler directly would be a
        // second action, not a production retry.
        const replay = new ReplayWindow(),
            buffers = packets.map((packet) => packet.payload)
        replay.save(frame, buffers)
        assert.deepEqual(replay.find(frame), buffers)
        replay.invalidate()
        assert.throws(() => replay.find(frame), /outside replay window/)
        assert.deepEqual(f.entry().growupFinance.data, rest.creditAfter)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.data,
            rest.creditAfter,
        )
        // An unclassified old accounting envelope must not be reinterpreted
        // as immediate debt and charged again by the new current-schema path.
        const legacy = structuredClone(f.entry())
        legacy.growupFinance.version = 1
        legacy.growupFinance.migrationBlocked = 'unknown-legacy-accounting-preserved'
        legacy.growupFinance.data.cur_liability = 1050
        const oldCash = legacy.growupFinance.data.cur_money
        f.game.activities.growup.permanentEntries.set(legacy.growup, legacy)
        gainGrowupMoney(f.game.activities.growup, legacy.growup, 60002, 100, 4)
        assert.equal(legacy.growupFinance.data.cur_liability, 1050)
        assert.equal(legacy.growupFinance.data.cur_money, oldCash + 100)
    } finally {
        f.store.close()
    }
})
