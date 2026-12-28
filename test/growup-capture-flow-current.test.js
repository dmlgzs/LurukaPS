import test from 'node:test'
import assert from 'node:assert/strict'
import samples from './fixtures/growup60002-official-20261218.json' with { type: 'json' }
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { recordCultTrialResult } from '../src/cult-trial.js'
import { offerGrowupEvent } from '../src/growup-event-offer.js'
import { growupPresentation } from '../src/growup-status-presentation.js'
import { cultivationScore } from '../src/growup-score.js'
import { committedPlayer } from './helpers/committed-player.js'
import { growupShopSnapshot } from '../src/growup-shop.js'

test('official60002 uses two dice, retains examination day until victory and then publishes the next-day snapshot', () => {
    const f = qualifiedGrowupFixture('growup-official-day-flow'),
        system = f.game.activities.growup
    try {
        f.game.rng = (max) => (max === 6 ? 4 : max - 1)
        f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })
        assert.deepEqual(
            f.entry().growup.growup_train_attr.map((row) => row.attr_value),
            [75, 61, 61, 61],
        )
        f.call('ActivityGrowUpTouchHeadReq', { activity_id: 60002 })
        assert.equal(f.entry().growup.is_touch_head, 1)
        f.store.transact(f.session.id, 0, (s) => {
            const g = system.ensure(s.activities[60002], 60002)
            g.cur_growup_stage = 2
            g.cur_cost_expedition_count = 3
            offerGrowupEvent(system, g, 60002, 3001)
        })
        const check = f.call('ActivityGrowUpEventSelectReq', {
                activity_id: 60002,
                event_id: 3001,
                optional_id: 3001000,
            }),
            proto = f.protocol.byName.get('CSProtoActivityGrowUpEventSelectReq'),
            reply = f.protocol.decode(proto.rsp, check.find((packet) => packet.id === proto.id).payload)
        assert.equal(reply.check_result.roll, 10, 'captured entrance check:5+5, not a one-die roll')
        f.call('ActivityGrowUpEventFinishReq', { activity_id: 60002 })
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60002].growup
            g.cur_growup_stage = 3
            g.action_count = 2
        })
        const last = f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
        assert.equal(f.entry().growup.cur_growup_stage, 3)
        assert.equal(f.entry().growup.action_count, 3)
        assert.equal(f.entry().growup.cur_growup_trail_stage, 1)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                cash = entry.growupFinance.data.cur_money
            entry.growup.cur_growup_stage = 4
            entry.growup.action_count = 0
            entry.growupRuntime.eventsDay = 4
            entry.growupRuntime.eventsPreparedDay = 4
            entry.growup.growup_status.push({
                status_id: 20065,
                cur_duration_time: 4,
                cur_enable_time: 1,
                cur_count: 0,
            })
            system.ensure(entry, 60002)
            assert.equal(entry.growup.cur_growup_stage, 3)
            assert.equal(entry.growup.action_count, 3)
            assert.equal(entry.growupFinance.data.cur_money, cash)
        })
        assert(last.some((packet) => packet.id === f.protocol.byName.get('CSProtoActivityGrowUpDayChangeSync').id))
        assert.deepEqual(
            last.map((p) => p.id).filter((id) => [10425, 10400].includes(id)),
            [10425, 10400],
        )
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 111 })
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, {
                battle_complete: true,
                star: 3,
                score: 6000,
                score_rate: 10000,
                status: 3,
                end_time: 1800000000,
            })
            recordCultTrialResult(f.tables, s, 1800000000)
        })
        const before = structuredClone(f.entry().growup.growup_train_attr),
            advanced = f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 111 }),
            day = f.protocol.byName.get('CSProtoActivityGrowUpDayChangeSync')
        assert.deepEqual(
            advanced.map((p) => p.id).filter((id) => [10422, 10434, 10425, 10400, 9617].includes(id)),
            [10422, 10434, 10425, 10400, 9617],
        )
        assert.equal(f.entry().growup.cur_stage, 2)
        assert.equal(f.entry().growup.rest_interact_chance, 2, 'Initial chance plus one, not two extra dice')
        assert.equal(f.entry().growup.cur_growup_stage, 4)
        assert.equal(f.entry().growup.action_count, 0)
        assert.equal(f.entry().growup.is_touch_head, 0)
        assert.equal(
            f.entry().growup.growup_status.find((row) => row.status_id === 20065).cur_duration_time,
            4,
            'returning from a migrated examination must not age the already-applied next day twice',
        )
        assert.deepEqual(
            f.protocol.decode(day.rsp, advanced.find((packet) => packet.id === day.id).payload).snapshot.train_attrs,
            before,
        )
    } finally {
        f.store.close()
    }
})

test('official straw purchase raises only its training option, keeps global experience zero and survives reload', () => {
    const f = qualifiedGrowupFixture('growup-official-straw'),
        system = f.game.activities.growup
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = system.ensure(entry, 60002)
            g.cur_stage = 2
            g.cur_growup_stage = 4
            g.cur_cost_expedition_count = 3
            g.train_options[0].train_lv = 2
            g.train_options[0].train_exp = 2
            system.effects(g, 60002, '23118', () => 0)
        })
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: samples.straw.goodId })
        const option = f.entry().growup.train_options.find((row) => row.train_option_id === 2)
        assert.equal(option.train_lv, 2)
        assert.equal(option.train_exp, 2)
        assert.equal(f.entry().growup.growup_train_exp, samples.straw.globalExp)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growupRuntime.trainingExpVersion = 1
            s.activities[60002].growup.growup_train_exp = 4
        })
        f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
        assert.equal(f.entry().growup.train_options.find((row) => row.train_option_id === 2).train_lv, 2)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002]
            system.effects(system.ensure(entry, 60002), 60002, '23117', () => 0)
        })
        const cash = 130,
            item = () =>
                growupShopSnapshot(f.tables, f.entry(), 60002, 60002)
                    .datas.flatMap((row) => row.data)
                    .find((row) => row.id === cash)
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: cash })
        assert.equal(item().state, 2)
        for (let i = 0; i < 3; i++) f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
        assert.equal(item().state, 1)
        assert.equal(item().is_sold, true, 'official flag retains purchase history after restocking')
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: cash })
        assert.equal(item().state, 2, 'the historical sold flag must not prevent a new-day purchase')
        f.store.flushPending()
        assert.equal(committedPlayer(f.store, f.session.id).persisted.activities[60002].growup.growup_train_exp, 0)
    } finally {
        f.store.close()
    }
})

test('both official final scores match the existing table model and terminal presentation retains phase3 and maximum stamina', () => {
    const f = qualifiedGrowupFixture('growup-official-score-contract'),
        system = f.game.activities.growup
    try {
        for (const sample of samples.endings) {
            assert.equal(cultivationScore(system, 60002, sample).total, sample.score)
            const g = {
                    ...structuredClone(f.entry().growup),
                    cur_stage: 4,
                    cur_growup_trail_stage: 4,
                    max_stamina_add: 30,
                },
                wire = growupPresentation(f.tables, g, 60002)
            assert.equal(wire.cur_stage, sample.curStage)
            assert.equal(wire.cur_growup_trail_stage, sample.curGrowupTrailStage)
            assert.equal(wire.growup_stamina.max_stamina, 130)
            assert(!Object.hasOwn(wire, 'max_stamina_add'))
            f.protocol.encode('cs.GrowUp', wire)
        }
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = system.ensure(entry, 60002),
                sample = samples.endings[0]
            g.cur_stage = 3
            g.cur_growup_trail_stage = 3
            g.growup_train_attr = structuredClone(sample.attrs)
            g.assist_chars = structuredClone(sample.chrs)
            g.trails = sample.trails.map((row) => ({ ...row, guid: g.guid }))
            entry.growupFinance.data = structuredClone(sample.credit)
            const ending = system.finish(
                g,
                60002,
                f.tables.get('game_events_cul_trial').find((row) => row.trialId === 311 && row.systemId === 60002),
            )
            assert.deepEqual(ending.credit_card, sample.credit)
            assert.deepEqual(system.endQuery(g, 60002).end_data[0].credit_card, sample.credit)
            entry.growupFinance.data.cur_money++
            assert.equal(ending.credit_card.cur_money, sample.credit.cur_money)
        })
    } finally {
        f.store.close()
    }
})
