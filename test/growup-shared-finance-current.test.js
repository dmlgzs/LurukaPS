import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { permanentModel, permanentRowUnlocked } from '../src/growup-permanent.js'
import { committedPlayer } from './helpers/committed-player.js'

test('10410 shared cultivation starts60002 with isolated money and supports paid training and paid rest without changing60001', () => {
    const f = petModelFixture('growup-shared-finance-current'),
        growup = () => f.state().activities[60002].growup,
        wallet = () => f.state().activities[60002].growupFinance.data,
        encode = f.protocol.encode.bind(f.protocol)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // Post-main/guide checkpoint only; no preceding chapter replay.
            s.tasks = []
            const required = [
                ...f.tables
                    .get('task')
                    .filter((row) => row.type === 1)
                    .map((row) => row.id),
                ...f.tables
                    .get('game_events')
                    .filter((row) => row.type === 60)
                    .map((row) => row.guideTaskId)
                    .filter(Boolean),
            ]
            s.taskRecords = [...new Set(required)].map((id) => ({ task_id: id, count: 1, time: 1 }))
        })
        f.call('EnterGame', { open_id: f.name }, {})
        const old = structuredClone(f.state().activities[60001]),
            globalMoney = f.state().player.attr_infos.attrs.find((row) => row.attr_id === 2)?.attr_val
        const request = { activity_id: 60002, starting_id: 201, starting_difficult_lv: 0, select_assist_char_ids: [] },
            frames = f.call('ActivityGrowUpStartSelectReq', request)
        assert.equal(growup().cur_starting_id, 201)
        assert.equal(wallet().cur_money, 10000)
        assert.equal(wallet().cur_liability, 0)
        assert.equal(wallet().total_loan_money, 20000)
        assert.equal(wallet().card_base[0].stage, 1)
        const credit = frames.find((frame) => frame.id === 10429)
        assert(credit)
        const decoded = f.protocol.decode(f.protocol.byName.get('CSProtoSyncGrowupCreditCardData').rsp, credit.payload)
        assert.equal(decoded.data.datas.cur_money, 10000)
        assert.equal(decoded.data.datas.card_base[0].money, 20000)
        assert.equal(f.state().player.attr_infos.attrs.find((row) => row.attr_id === 2)?.attr_val, globalMoney)
        f.call('ActivityGrowUpStartSelectReq', request)
        assert.equal(wallet().cur_money, 10000, 'retry cannot reset the run or grant initial money again')
        const row = f.tables
                .get('game_events_cul_train')
                .find((r) => r.systemId === 60002 && r.trainOption === 1 && r.trainLevel === 1),
            checkpoint = structuredClone(f.state())
        f.protocol.encode = (type, value) => {
            if (type === f.protocol.byName.get('CSProtoSyncGrowupCreditCardData').rsp)
                throw Error('growup-finance-codec')
            return encode(type, value)
        }
        assert.throws(
            () => f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 }),
            /growup-finance-codec/,
        )
        assert.deepEqual(f.state(), checkpoint)
        f.protocol.encode = encode
        f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })
        assert.equal(wallet().cur_money, 10000 - row.cost)
        assert.equal(growup().cond_round_data.train_count[0].value, 1)
        const previous = wallet().cur_money
        f.call('ActivityGrowUpRestReq', { activity_id: 60002 })
        assert.equal(wallet().cur_money, previous + 1600)
        assert.equal(growup().cond_round_data.rest_count, 1)
        assert.deepEqual(f.state().activities[60001].growup, old.growup)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.data,
            wallet(),
        )
        const model = permanentModel(f.game.activities.growup, 60002),
            group = model.groups.get(7),
            ledger = { unlocked: [202], endings: {} }
        assert(permanentRowUnlocked(model, ledger, group.rows.get(3)))
        assert(
            !permanentRowUnlocked(model, ledger, group.rows.get(4)),
            'target-level conditions are checked independently',
        )
        ledger.endings.proof = { ending_id: 205 }
        assert(permanentRowUnlocked(model, ledger, group.rows.get(4)))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
