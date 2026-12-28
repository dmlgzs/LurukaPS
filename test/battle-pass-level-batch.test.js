import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { prepareBattlePass } from '../src/battle-pass.js'
const quantity = (s, id) => s.player.sbag_infos.items.filter((x) => x.itemid === id).reduce((n, x) => n + x.itemnum, 0)
test('battle pass batch grants only reached free layers on an unpaid account and is idempotent', () => {
    const f = achievementFixture('pass-batch-free')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            prepareBattlePass(f.tables, s, 1800000000).ledger.level = 3
        })
        const before = f.state().player.basic_info.gold,
            paidBefore = quantity(f.state(), 400002),
            packets = f.call('BattlePassGetAllLevelReward')
        const result = f.reply(packets, 18004)
        assert(result.rewards.length > 0)
        assert.equal(result.src, 132)
        const ledger = prepareBattlePass(f.tables, f.state(), 1800000000).ledger
        assert.deepEqual(ledger.free, [1, 2, 3])
        assert.deepEqual(ledger.paid, [])
        assert.equal(f.state().player.basic_info.gold, before + 2000)
        assert.equal(quantity(f.state(), 400002), paidBefore)
        assert.deepEqual(f.reply(f.call('BattlePassGetAllLevelReward'), 18004).rewards, [])
        assert.equal(f.state().player.basic_info.gold, before + 2000)
    } finally {
        f.store.close()
    }
})
test('18004 mixed layers pay both tracks without a single-track source or a duplicate payout', () => {
    const f = achievementFixture('pass-batch-mixed')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const { ledger } = prepareBattlePass(f.tables, s, 1800000000)
            ledger.level = 1
            ledger.pay_state = 1
        })
        const claim = () => f.reply(f.call('BattlePassGetAllLevelReward'), 18004)
        const result = claim()
        assert(result.rewards.length >= 2)
        assert.equal(result.src ?? 0, 0)
        const { ledger } = prepareBattlePass(f.tables, f.state(), 1800000000)
        assert.deepEqual(ledger.free, [1])
        assert.deepEqual(ledger.paid, [1])
        const retry = claim()
        assert.deepEqual(retry.rewards, [])
        assert.equal(retry.src ?? 0, 0)
    } finally {
        f.store.close()
    }
})
test('paid battle pass batch leaves the marked soul tier unclaimed while granting ordinary paid levels and free level30', () => {
    // This case exercises the legacy direct-choice box. The current useType 28
    // stored gift is covered by battle-pass-stored-soul-current.test.js.
    const f = achievementFixture('pass-batch-paid', ':memory:', {
        prepareTables(tables) {
            const find = tables.find.bind(tables)
            tables.find = (name, id) => {
                const row = find(name, id)
                return name === 'common_item' && id === 1520900 && row ? { ...row, useType: 3 } : row
            }
        },
    })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const { ledger } = prepareBattlePass(f.tables, s, 1800000000)
            ledger.level = 30
            ledger.pay_state = 1
        })
        const boxes = quantity(f.state(), 1520900),
            packets = f.call('BattlePassGetAllLevelReward'),
            ledger = prepareBattlePass(f.tables, f.state(), 1800000000).ledger
        assert.equal(ledger.free.length, 30)
        assert.equal(ledger.paid.length, 29)
        assert(!ledger.paid.includes(30))
        assert.equal(quantity(f.state(), 1520900), boxes)
        const sync = f.protocol.decode('SCBattlePassLevelRewardSync', packets.find((p) => p.id === 18007).payload)
        assert.deepEqual(sync.recved_pay_rewards, ledger.paid)
        assert.deepEqual(f.reply(f.call('BattlePassGetAllLevelReward'), 18004).rewards, [])
    } finally {
        f.store.close()
    }
})
test('refunded paid batch still permits free layers and a failed batch reply rolls back all grants and receipts', () => {
    const f = achievementFixture('pass-batch-refund')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const { ledger } = prepareBattlePass(f.tables, s, 1800000000)
            ledger.level = 2
            ledger.pay_state = 2
            ledger.is_refund = true
        })
        const before = f.state(),
            encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (type, value) => {
            if (type === 'cs.Rewards' && value?.rewards?.length) throw Error('batch codec')
            return encode(type, value)
        }
        assert.throws(() => f.call('BattlePassGetAllLevelReward'), /batch codec/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        f.call('BattlePassGetAllLevelReward')
        const ledger = prepareBattlePass(f.tables, f.state(), 1800000000).ledger
        assert.deepEqual(ledger.free, [1, 2])
        assert.deepEqual(ledger.paid, [])
    } finally {
        f.store.close()
    }
})
