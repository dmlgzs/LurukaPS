import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { recordCultTrialResult } from '../src/cult-trial.js'
import { grantRewards } from '../src/rewards.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'
import { spendCurrency } from '../src/inventory.js'

const balance = (state, id = 1004) => state.player.attr_infos.attrs.find((row) => row.attr_id === id)?.attr_val ?? '0'

test('60002 actual10420 spends hunting points once and table attribute, money and companion effects apply only at next10410', () => {
    const f = qualifiedGrowupFixture('growup-hunt-points-upgrade-current')
    try {
        const activity = 60002,
            system = f.game.activities.growup
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted final-examination checkpoint: the test targets permanent
            // upgrades, not a replay of all training days and three battles.
            const entry = s.activities[activity],
                g = entry.growup,
                config = system.config(activity),
                wallet = entry.growupFinance.data
            Object.assign(g, {
                cur_stage: 3,
                cur_growup_trail_stage: 3,
                cur_growup_stage: config.trainingDayNum1 + config.trainingDayNum2 + config.trainingDayNum3,
            })
            g.trails = [111, 211].map((trail_id) => ({ trail_id, star: 3, score: '6000', rate: 10000, guid: g.guid }))
            for (const attr of g.growup_train_attr) attr.attr_value = 1000
            const bills = [20000, 40000, 50000].map((money, i) => ({ day: 0, stage: i + 1, money, type: 1 }))
            wallet.card_base = [bills[2]]
            wallet.history = [
                ...bills.map((bill) => ({ history: { ...bill }, card_type: 0 })),
                ...bills.slice(0, 2).map((bill) => ({ history: { ...bill }, card_type: 1 })),
            ]
            wallet.total_loan_money = 110000
        })
        const final = { activity_id: activity, trial_id: 311 }
        f.call('SelectCultTrial', final)
        f.call('EnterCultTrial', final)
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
        f.call('CultTrialSwitchStep', final)
        f.call('WorldPoint', { point_id: 0 })
        assert.equal(balance(f.state()), '500', 'the observed ordinary201 ending credits its own reward')
        f.store.transact(f.session.id, 0, (s) => spendCurrency(s, 1004, 500))
        assert.equal(
            balance(f.state()),
            '0',
            'private spent-balance checkpoint for the existing insufficient-cost case',
        )
        assert.equal(f.entry().growupPermanent.levels[1], 0)
        assert.throws(() => f.call('ActivityGrowUpExcultivationReq', { activity_id: activity, type: 1 }), {
            code: ErrorCode.ActivityGrowUpExcultivationCostLimit,
        })
        f.store.transact(f.session.id, 0, (s) => {
            // Test funding only. This is neither a production reward producer
            // nor permission to modify the user's live currency balance.
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 1004, itemnum: 500 }])
        })
        const starting = {
            activity_id: activity,
            starting_id: 201,
            starting_difficult_lv: 0,
            select_assist_char_ids: [],
        }
        f.call('ActivityGrowUpResetReq', { activity_id: activity })
        f.call('ActivityGrowUpStartSelectReq', starting)
        const running = structuredClone(f.entry().growup),
            seal = structuredClone(f.entry().growupRuntime.initialPerks),
            oldCurrency = balance(f.state(), 1002),
            oldMoney = f.entry().growupFinance.data.cur_money,
            request = f.protocol.byName.get('CSProtoActivityGrowUpExcultivationReq'),
            frame = {
                id: request.id,
                seq: 60000,
                payload: f.protocol.encode(request.req, { activity_id: activity, type: 1 }),
            },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupExcultivationData').rsp)
                throw Error('hunting-upgrade-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /hunting-upgrade-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'failed10421 encoding rolls back balance, level and receipt')
        const packets = f.game.dispatch(f.session, frame),
            sync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncGrowupExcultivationData').id),
            levels = f.protocol
                .decode(f.protocol.byId.get(sync.id).rsp, sync.payload)
                .data.find((r) => r.activity_id === activity),
            currencySync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id)
        assert.equal(levels.datas.find((row) => row.type === 1).level, 1)
        assert.equal(balance(f.state()), '450')
        assert(currencySync, '5008 must update the client currency bar immediately')
        f.game.dispatch(f.session, frame)
        assert.equal(balance(f.state()), '450', 'same upgrade request is idempotent')
        f.call('ActivityGrowUpExcultivationReq', { activity_id: activity, type: 2 })
        f.call('ActivityGrowUpExcultivationReq', { activity_id: activity, type: 6 })
        assert.equal(balance(f.state()), '350')
        assert.equal(balance(f.state(), 1002), oldCurrency, 'do not spend the old activity currency')
        assert.deepEqual(f.entry().growup, running, 'paid upgrades do not rewrite the in-progress run')
        assert.deepEqual(f.entry().growupRuntime.initialPerks, seal)
        assert.equal(f.entry().growupFinance.data.cur_money, oldMoney)
        f.call('ActivityGrowUpResetReq', { activity_id: activity })
        f.call('ActivityGrowUpStartSelectReq', starting)
        const next = f.entry().growup,
            perks = f.entry().growupRuntime.initialPerks
        assert.notEqual(next.guid, running.guid)
        for (const attr of next.growup_train_attr)
            assert.equal(
                attr.attr_value,
                running.growup_train_attr.find((a) => a.attr_id === attr.attr_id).attr_value + 5,
            )
        assert.equal(f.entry().growupFinance.data.cur_money, oldMoney + 1000)
        assert.equal(
            next.assist_chars.find((row) => row.assist_char_id === 200).bond,
            running.assist_chars.find((row) => row.assist_char_id === 200).bond + 4,
        )
        assert.equal(perks.bonds[201], 4)
        assert(
            !next.assist_chars.some((row) => row.assist_char_id === 201),
            'an unselected companion is not silently added',
        )
        assert.deepEqual(next.day_start_snapshot.train_attrs, next.growup_train_attr)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(balance(saved), '350')
        assert.equal(saved.activities[activity].growupPermanent.levels[6], 1)
        assert.deepEqual(saved.activities[activity].growupRuntime.initialPerks, perks)
    } finally {
        f.store.close()
    }
})
