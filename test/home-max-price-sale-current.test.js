import test from 'node:test'
import assert from 'node:assert/strict'
import { homeOrderFixture } from './home-order-progress-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import { exchangeCatalogue, exchangeClock } from '../src/home-exchange.js'
import { captureMaxPriceQuote } from '../src/home-max-price-sale-progress.js'

test('current maximum-price sale credits actual settlement from a frozen quote without counting selection, cancel or unproven legacy prices', () => {
    const f = homeOrderFixture('home-max-price-sale-current'),
        achievement = 2050004,
        currency = exchangeCatalogue(f.tables).currency,
        balance = () => BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === currency)?.attr_val ?? '0'),
        current = () => f.state().achievements.entries[achievement],
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    try {
        assert(achievementCatalogue(f.tables).rules.get(achievement).supported)
        const exp = f.tables
            .get('home_level')
            .filter((r) => r.id < 5)
            .reduce((sum, r) => sum + r.exp, 0)
        f.edit((s) =>
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 1003, itemnum: exp - Number(s.home.experienceTotal) }]),
        )
        f.call('CSExchangeOrderBoard')
        const maximum = exchangeCatalogue(f.tables).increase[1],
            item = f.tables
                .get('home_exchange_item')
                .find((r) => f.state().homeExchange.market.changes[r.id] === maximum)
        assert.equal(maximum, 35)
        assert(item)
        f.edit((s) => grantRewards(f.tables, s, [{ itemtype: 3, itemid: item.itemId, itemnum: 3 }]))
        const reserve = (num = 1) => f.call('CSAddExchangeObj', { id: item.id, type: item.type, num })
        reserve()
        const firstQuote = structuredClone(f.state().homeExchange.box[0].max_price_quote),
            highQuote = structuredClone(f.state()),
            highEntry = highQuote.homeExchange.box[0],
            tutorialPercent = Number(
                f.tables
                    .get('game')
                    .find((r) => r.title === 'HOME_EXCHANGE_FIRST_INCREASE')
                    .value.split('|')[0]
                    .split('#')[2],
            )
        delete highEntry.max_price_quote
        assert(tutorialPercent > maximum)
        assert.equal(captureMaxPriceQuote(highQuote, highEntry, tutorialPercent, maximum, 1, f.now()), false)
        assert.equal(
            highEntry.max_price_quote,
            undefined,
            'tutorial rates above the ordinary cap are not the exact maximum quote',
        )
        reserve(2)
        assert.equal(f.state().homeExchange.box[0].num, 3)
        assert.deepEqual(
            f.state().homeExchange.box[0].max_price_quote,
            firstQuote,
            'merged reservations retain the first proven subset',
        )
        assert.equal(current()?.finishTime ?? 0, 0, 'placing goods is not a completed sale')
        f.call('CSCancelExangeObj', { id: item.id })
        assert.equal(f.state().homeExchange.box.length, 0)
        assert.equal(f.state().homeExchange.maxPriceSale, undefined)
        reserve()
        const legacyPrice = f.state().homeExchange.box[0].unitPrice
        f.edit((s) => {
            delete s.homeExchange.box[0].max_price_quote
        })
        const beforeLegacy = balance()
        f.call('CSSettleImmediately')
        assert.equal(balance() - beforeLegacy, BigInt(legacyPrice), 'a legacy quote still pays normally')
        assert.equal(current()?.finishTime ?? 0, 0, 'rounded price or wallet history cannot prove the original percent')
        assert.equal(f.state().homeExchange.maxPriceSale, undefined)
        reserve()
        const entry = f.state().homeExchange.box[0],
            quoted = structuredClone(entry.max_price_quote)
        assert.equal(quoted.increase_percent, maximum)
        assert.equal(quoted.unit_price, entry.unitPrice)
        assert.equal(current()?.finishTime ?? 0, 0)
        f.setNow(exchangeClock(f.tables, f.now()).settleAt)
        const before = f.state(),
            sql = disk(),
            money = balance(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('max-price-sale-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id), /max-price-sale-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const paid = f.game.tick(f.session.id)
        assert(balance() > money)
        assert(paid.some((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id))
        assert.equal(current().value, 1)
        assert(current().finishTime > 0)
        assert.deepEqual(f.state().homeExchange.maxPriceSale.quote, quoted)
        assert.equal(f.state().homeExchange.maxPriceSale.kind, 'scheduled')
        const source = structuredClone(f.state().homeExchange.maxPriceSale),
            terminal = structuredClone(current()),
            paidMoney = balance()
        f.game.tick(f.session.id)
        f.call('CSHistoryReport')
        assert.equal(balance(), paidMoney)
        assert.deepEqual(f.state().homeExchange.maxPriceSale, source)
        assert.deepEqual(current(), terminal)
        f.call('AchievementReward', { u32: achievement })
        assert.equal(current().claimed, true)
        const claimed = structuredClone(current()),
            login = f.protocol.byName.get('CSProtoEnterGame'),
            peer = {}
        f.game.dispatch(peer, {
            id: login.id,
            seq: 1,
            payload: f.protocol.encode(login.req, { open_id: 'home-max-price-sale-current' }),
        })
        assert.deepEqual(current(), claimed)
        assert.deepEqual(f.state().homeExchange.maxPriceSale, source)
        assert.deepEqual(JSON.parse(disk().state).homeExchange.maxPriceSale, source)
        const archive = { version: 999, note: 'unknown optional source' },
            add = f.protocol.byName.get('CSProtoCSAddExchangeObj')
        f.edit((s) => {
            s.homeExchange.maxPriceSale = archive
        })
        f.game.dispatch(peer, {
            id: add.id,
            seq: 2,
            payload: f.protocol.encode(add.req, { id: item.id, type: item.type, num: 1 }),
        })
        const beforeUnknown = balance()
        f.setNow(exchangeClock(f.tables, f.now()).settleAt)
        f.game.tick(f.session.id)
        assert(balance() > beforeUnknown, 'unknown optional statistics cannot roll back a normal shipment payout')
        assert.deepEqual(f.state().homeExchange.maxPriceSale, archive)
        assert.deepEqual(current(), claimed)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
