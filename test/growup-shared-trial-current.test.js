import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { recordCultTrialResult } from '../src/cult-trial.js'
import { committedPlayer } from './helpers/committed-player.js'

const grossFor = (tables, trialId) => {
    const trial = tables.get('game_events_cul_trial').find((row) => row.systemId === 60002 && row.trialId === trialId),
        ids = trial.effect1.split('|')[2].split('#').map(Number),
        money = tables.get('game_events_cul_effect').find((row) => ids.includes(row.Id) && row.type === 32)
    return Number(money.param.split('#')[0])
}

test('shared live examination accepts compound rewards once, pays due debt and schedules the next stage', () => {
    const f = qualifiedGrowupFixture('growup-shared-live-exam'),
        credit = () => f.entry().growupFinance.data
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60002].growup
            g.cur_growup_trail_stage = 1
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 111 })
        assert.equal(f.state().world.map_id, 6570)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted finished-examination checkpoint,not a full combat replay.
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
        const before = credit().cur_money
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 111 })
        assert.equal(credit().cur_money, before + grossFor(f.tables, 111) - 20000)
        assert.equal(credit().cur_liability, 0)
        assert.equal(credit().total_loan_money, 60000)
        assert.equal(credit().card_base.length, 1)
        assert.equal(credit().card_base[0].stage, 2)
        assert(credit().history.some((row) => row.card_type === 1 && row.history.stage === 1))
        assert.equal(f.entry().growup.cur_stage, 2)
        const settled = structuredClone(credit())
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 111 })
        assert.deepEqual(credit(), settled)
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.data, settled)
    } finally {
        f.store.close()
    }
})

test('shared legal sweep with insufficient repayment ends in LOCAL bankruptcy without a successful ending or permanent unlock', () => {
    const f = qualifiedGrowupFixture('growup-shared-bankrupt-sweep')
    let runGuid
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup,
                wallet = entry.growupFinance.data
            runGuid = g.guid
            g.cur_growup_trail_stage = 1
            for (const attr of g.growup_train_attr) attr.attr_value = 1000
            entry.growupArchive = {
                version: 1,
                archive: [],
                history_trail_stage: 1,
                endless_max_score: '0',
                endless_max_wave: 0,
                rank_permyriad_max: 0,
                trails: [{ trail_id: 111, star: 3, score: '6000', guid: g.guid }],
            }
            // Prior earned sweep history and exhausted shop-credit checkpoint.
            wallet.cur_money = 0
            wallet.card_base.push({ day: 2, stage: 0, money: 50000, type: 2 })
            wallet.total_loan_money += 50000
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 111 })
        const previous = f.entry().growupArchive.trails
        const packets = f.call('SweepCultTrial', { activity_id: 60002, trial_id: 111 })
        assert.deepEqual(
            f.protocol.decode(f.protocol.byId.get(9616).rsp, packets.find((p) => p.id === 9616).payload).data[0].trails,
            previous,
        )
        assert.equal(f.entry().growup.cur_starting_id, 0)
        assert.equal(f.entry().growup.end_data.complete_end.length, 0)
        assert.equal(Object.keys(f.entry().growupPermanent.endings).length, 0)
        assert.equal(f.entry().growupFailedRuns[runGuid].due, 70000)
        assert.equal(f.entry().growupFailedRuns[runGuid].credit_card.cur_money, grossFor(f.tables, 111))
        f.call('SweepCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('ActivityGrowUpStartSelectReq', {
            activity_id: 60002,
            starting_id: 201,
            starting_difficult_lv: 0,
            select_assist_char_ids: [],
        })
        assert.notEqual(f.entry().growup.guid, runGuid)
        assert.equal(f.entry().growupFinance.data.cur_money, 10000)
        assert(f.entry().growupFailedRuns[runGuid])
    } finally {
        f.store.close()
    }
})
