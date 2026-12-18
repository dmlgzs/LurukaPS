import test from 'node:test'
import assert from 'node:assert/strict'
import samples from './fixtures/growup60002-official-20261218.json' with { type: 'json' }
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { growupFinanceState } from '../src/growup-finance.js'
import { committedPlayer } from './helpers/committed-player.js'
import { growupShopSnapshot } from '../src/growup-shop.js'

test('official60002 opening and knife purchase match bill history, future liability and total issued debt', () => {
    const f = qualifiedGrowupFixture('growup-official-credit-contract')
    try {
        assert.deepEqual(f.entry().growupFinance.data, samples.opening.credit)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                system = f.game.activities.growup,
                g = system.ensure(entry, 60002)
            g.cur_stage = 2
            g.cur_growup_stage = 4
            g.cur_cost_expedition_count = 3
            entry.growupRuntime.eventsDay = 4
            entry.growupRuntime.eventsPreparedDay = 4
            entry.growupFinance.data = structuredClone(samples.knife.before)
            system.effects(g, 60002, '23118', () => 0)
        })
        f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: samples.knife.goodId })
        assert.deepEqual(f.entry().growupFinance.data, samples.knife.after)
        const shop = growupShopSnapshot(f.tables, f.entry(), 60002, 60002).datas.find((row) => row.type === 3)
        assert.equal(shop.data.find((row) => row.id === 87).state, 3)
        assert.equal(shop.data.find((row) => row.id === 88).state, 1, 'next grade is stocked immediately on purchase')
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.data,
            samples.knife.after,
        )
    } finally {
        f.store.close()
    }
})

test('known local v1 future-bill accounting migrates once without changing cash or losing its original snapshot', () => {
    const f = qualifiedGrowupFixture('growup-official-credit-migration')
    try {
        const original = {
            ...structuredClone(samples.opening.credit),
            cur_liability: 20000,
            history: [],
            total_loan_money: 0,
        }
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                system = f.game.activities.growup,
                g = system.ensure(entry, 60002)
            entry.growupFinance.version = 1
            entry.growupFinance.data = structuredClone(original)
            assert.deepEqual(growupFinanceState(system, g, 60002), samples.opening.credit)
            assert.deepEqual(entry.growupFinance.migration.original, original)
            assert.equal(entry.growupFinance.version, 2)
            assert.deepEqual(growupFinanceState(system, g, 60002), samples.opening.credit)
        })
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growupFinance.migration.original,
            original,
        )
    } finally {
        f.store.close()
    }
})
