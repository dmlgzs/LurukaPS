import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { recordCultTrialResult } from '../src/cult-trial.js'

export function endingRewardFixture(name) {
    const f = qualifiedGrowupFixture(name)
    const checkpoint = (trialId = 311) =>
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted final-day checkpoint; only final protocol boundaries are
            // exercised, not a replay of the twelve training days or battles.
            const entry = s.activities[60002],
                g = entry.growup,
                config = f.game.activities.growup.config(60002),
                trial = f.tables.get('game_events_cul_trial').find((row) => row.trialId === trialId)
            Object.assign(g, {
                cur_stage: 3,
                cur_growup_trail_stage: 3,
                cur_growup_stage: config.trainingDayNum1 + config.trainingDayNum2 + config.trainingDayNum3,
                select_trail_id: trialId,
            })
            for (const attr of g.growup_train_attr) attr.attr_value = 1000
            g.trails = [1, 2].map((phase) => {
                const earlier = f.tables
                    .get('game_events_cul_trial')
                    .find(
                        (row) =>
                            row.systemId === 60002 &&
                            row.phase === phase &&
                            row.difficult === trial.difficult &&
                            String(row.staring).split('|').map(Number).includes(g.cur_starting_id),
                    )
                if (!earlier) throw Error('Missing fixture examination for the current opening')
                return { trail_id: earlier.trialId, star: 3, score: '6000', rate: 10000, guid: g.guid }
            })
            if (trial.difficult) throw Error('Fixture only uses current ordinary endings')
            const wallet = entry.growupFinance.data,
                bills = [20000, 40000, 50000].map((money, i) => ({ day: 0, stage: i + 1, money, type: 1 }))
            wallet.cur_money = 10000
            wallet.card_base = [bills[2]]
            wallet.history = [
                ...bills.map((bill) => ({ history: { ...bill }, card_type: 0 })),
                ...bills.slice(0, 2).map((bill) => ({ history: { ...bill }, card_type: 1 })),
            ]
            wallet.total_loan_money = 110000
        })
    const ready = (trialId = 311) => {
        checkpoint(trialId)
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: trialId })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: trialId })
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, {
                battle_complete: true,
                star: 3,
                score: 6000,
                score_rate: 10000,
                status: 3,
                end_time: f.game.clock(),
            })
            recordCultTrialResult(f.tables, s, f.game.clock())
        })
    }
    const restart = (startingId = 201) => {
        f.call('ActivityGrowUpResetReq', { activity_id: 60002 })
        return f.call('ActivityGrowUpStartSelectReq', {
            activity_id: 60002,
            starting_id: startingId,
            starting_difficult_lv: 0,
            select_assist_char_ids: [],
        })
    }
    return {
        ...f,
        checkpoint,
        ready,
        restart,
        balance: () => f.state().player.attr_infos.attrs.find((row) => row.attr_id === 1004)?.attr_val ?? '0',
    }
}
