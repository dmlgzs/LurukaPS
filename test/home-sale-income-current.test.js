import test from 'node:test'
import assert from 'node:assert/strict'
import { homeOrderFixture } from './home-order-progress-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { exchangeCatalogue, exchangeUnitPrice, exchangeClock } from '../src/home-exchange.js'
import { homeSaleIncomeValue, recordHomeSaleIncome } from '../src/home-sale-income-progress.js'
import { journeyModel } from '../src/journey.js'

test('current manual and scheduled sale income uses actual credited currency once and publishes durable journey progress in the settlement tick', () => {
    const f = homeOrderFixture('home-sale-income-current'),
        raw = (s = f.state()) => homeSaleIncomeValue(f.tables, s, [16074, 100000]),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        currency = exchangeCatalogue(f.tables).currency,
        balance = () => BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === currency)?.attr_val ?? '0')
    try {
        const model = journeyModel(f.tables)
        assert([2030505, 2030506].every((id) => model.byTarget.get(id).supported))
        const exp = f.tables
            .get('home_level')
            .filter((r) => r.id < 5)
            .reduce((n, r) => n + r.exp, 0)
        f.edit((s) =>
            grantRewards(f.tables, s, [
                { itemtype: 10, itemid: 1003, itemnum: exp - Number(s.home.experienceTotal) },
                { itemtype: 10, itemid: currency, itemnum: 200000 },
            ]),
        )
        f.call('CSExchangeOrderBoard')
        f.call('GMCommand', { command: Buffer.from(`give 10 ${currency} 10000`).toString('base64') })
        assert.equal(raw(), 0, 'ordinary unrelated rewards and GM money are not goods-sale income')
        const old = structuredClone(f.state())
        old.homeExchange.history = [{ profit: 200000, extra_num: 10000 }]
        assert.equal(raw(old), 0, '90-day financial history is not a lifetime acquisition proof')
        const original = f.tables.get('home_exchange_item').find((r) => r.price > 0),
            price = exchangeUnitPrice(f.tables, f.state(), original.id),
            num = Math.ceil(10000 / price),
            principal = price * num,
            reserve = { id: original.id, num, type: original.type }
        assert(principal <= exchangeCatalogue(f.tables).limit)
        f.edit((s) => grantRewards(f.tables, s, [{ itemtype: 3, itemid: original.itemId, itemnum: num + 2 }]))
        f.call('CSAddExchangeObj', reserve)
        assert.equal(raw(), 0)
        f.call('CSCancelExangeObj', { id: original.id })
        assert.equal(raw(), 0)
        f.call('CSAddExchangeObj', reserve)
        const before = structuredClone(f.state()),
            beforeDisk = disk(),
            money = balance(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('sale-income-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('CSSettleImmediately'), /sale-income-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const paid = f.call('CSSettleImmediately'),
            sync = paid.find((p) => p.id === 11880),
            ack = f.protocol.byName.get('CSProtoCSSettleImmediately').id
        assert.equal(balance() - money, BigInt(principal))
        assert.equal(raw(), principal)
        assert.equal(decode(sync).journey_target.find((r) => r.target_id === 2030505).target_reward_status, 1)
        assert(paid.indexOf(sync) < paid.findIndex((p) => p.id === ack))
        assert.equal(f.state().journey.targets[2030506].value, principal)
        f.call('CSSettleImmediately')
        f.call('CSHistoryReport')
        assert.equal(raw(), principal)
        f.call('CSAddExchangeObj', { id: original.id, num: 1, type: original.type })
        const savedQuote = f.state().homeExchange.box[0].unitPrice,
            tier = f.tables
                .get('home_exchange_sell_extrareward')
                .filter((r) => r.SellNum <= 1)
                .sort((a, b) => b.SellNum - a.SellNum)[0],
            extra = Math.floor((savedQuote * tier.YieldIncreases) / 10000),
            at = exchangeClock(f.tables, f.now()).settleAt
        f.setNow(at)
        const ready = structuredClone(f.state()),
            readyDisk = disk(),
            beforeMoney = balance()
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('scheduled-income-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.game.tick(f.session.id), /scheduled-income-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), ready)
        assert.deepEqual(disk(), readyDisk)
        const tick = f.game.tick(f.session.id),
            tickSync = tick.find((p) => p.id === 11880),
            total = principal + savedQuote + extra
        assert(tickSync, 'scheduled settlement updates journey without waiting for another request')
        assert.equal(raw(), total)
        assert.equal(balance() - beforeMoney, BigInt(savedQuote + extra))
        assert.equal(
            decode(tickSync).journey_target.find((r) => r.target_id === 2030506).target_progress[0].condition_val,
            total,
        )
        assert.deepEqual(JSON.parse(disk().state).homeExchange.saleIncome, f.state().homeExchange.saleIncome)
        f.game.tick(f.session.id)
        f.call('CSHistoryReport')
        assert.equal(raw(), total)
        const unknown = structuredClone(f.state())
        unknown.homeExchange.saleIncome = { version: 999, total: '100000' }
        const archived = structuredClone(unknown.homeExchange.saleIncome)
        assert.equal(recordHomeSaleIncome(unknown, currency, [{ itemtype: 10, itemid: currency, itemnum: 10 }]), false)
        assert.equal(raw(unknown), null)
        assert.deepEqual(unknown.homeExchange.saleIncome, archived)
        const proof = structuredClone(f.state().homeExchange.saleIncome),
            receipt = structuredClone(f.state().journey.targets[2030505]),
            login = f.protocol.byName.get('CSProtoEnterGame')
        const peer = {}
        f.game.dispatch(peer, {
            id: login.id,
            seq: 1,
            payload: f.protocol.encode(login.req, { open_id: 'home-sale-income-current' }),
        })
        assert.deepEqual(f.state().homeExchange.saleIncome, proof)
        assert.deepEqual(f.state().journey.targets[2030505], receipt)
        assert.equal(raw(), total)
        // A future/unknown optional statistics version must not prevent a
        // real scheduled payout or the separate normal-currency achievement.
        const archive = { version: 999, total: '100000' },
            entry = f.protocol.byName.get('CSProtoCSAddExchangeObj')
        f.edit((s) => {
            s.homeExchange.saleIncome = archive
        })
        f.game.dispatch(peer, {
            id: entry.id,
            seq: 2,
            payload: f.protocol.encode(entry.req, { id: original.id, num: 1, type: original.type }),
        })
        const finalMoney = balance(),
            normalIncome = BigInt(f.state().homeCurrencyAcquisition.total)
        f.setNow(exchangeClock(f.tables, f.now()).settleAt)
        const unclassified = f.game.tick(f.session.id)
        assert(balance() > finalMoney)
        assert(BigInt(f.state().homeCurrencyAcquisition.total) > normalIncome)
        assert.deepEqual(f.state().homeExchange.saleIncome, archive)
        assert.equal(raw(), null)
        assert(
            unclassified.some((p) => p.id === 9900 && decode(p).achievements.some((r) => r.id === 2050001)),
            'known currency achievements update even when optional sale statistics cannot be read',
        )
    } finally {
        f.close()
    }
})
