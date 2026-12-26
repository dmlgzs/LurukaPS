import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { homeOrderFixture } from './home-order-progress-fixture.js'
import { exchangeClock } from '../src/home-exchange.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables)
function fixture() {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (n, r = {}, who = session) => {
        const e = protocol.byName.get('CSProto' + n)
        return game
            .dispatch(who, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) })
            .map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    call('EnterGame', { open_id: 'exchange-history' })
    return { protocol, store, game, session, call, state: () => store.load(session.id).state }
}
test('6220 and 6228 chart the preceding seven business days and recover an exact early manual sale only once', () => {
    const f = homeOrderFixture('home-report-early', ':memory:', { now: 1798313318 })
    const decode = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const report = () => decode(f.call('CSHistoryReport'), 6220).info
    try {
        const entry = { history_time: 1798315200, profit: 148323, settle_num: 1009, extra_num: 0 }
        f.edit((s) => {
            s.home.level = 6
            s.homeExchange = {
                history: [entry],
                box: [],
                settlementReceipt: { kind: 'manual', day: 20814, time: f.now(), principal: entry.profit, extra: 0 },
            }
        })
        const wallet = () => f.state().player.attr_infos.attrs.find((r) => r.attr_id === 103)?.attr_val
        const before = wallet()
        const pre = report()
        assert.equal(pre.length, 7)
        assert(pre.every((row) => row.profit === 0))
        f.setNow(entry.history_time)
        const tick = f.game.tick(f.session.id, f.session)
        const info = decode(tick, 6228).history.info
        assert.equal(info.length, 7)
        assert.deepEqual(info.at(-1), { ...entry, history_time: 1798214400 })
        assert.deepEqual(report(), info)
        assert.equal(wallet(), before)
        assert.deepEqual(f.state().homeExchange.history, [entry])
        f.setNow(entry.history_time + 86400)
        const next = report()
        assert.equal(next.at(-2).profit, 148323)
        assert.equal(next.at(-1).profit, 0)
        assert.equal(wallet(), before)
    } finally {
        f.close()
    }
})
test('6220 projects the entire pre-reset day when the last of several manual sales was before reset', () => {
    const f = homeOrderFixture('early-sales-report', ':memory:', { now: 1798315201 })
    try {
        const entry = { history_time: 1798315200, profit: 170410, settle_num: 1160, extra_num: 0 }
        f.edit((s) => {
            s.homeExchange = {
                history: [entry],
                box: [],
                settlementReceipt: { kind: 'manual', day: 20814, time: 1798314464, principal: 37, extra: 0 },
            }
        })
        const report = () =>
            f.protocol.decode(
                f.protocol.byId.get(6220).rsp,
                f.call('CSHistoryReport').find((p) => p.id === 6220).payload,
            ).info
        assert.deepEqual(report().at(-1), { ...entry, history_time: 1798214400 })
        f.edit((s) => {
            s.homeExchange.settlementReceipt.time = 1798315201
        })
        assert.equal(report().at(-1).profit, 0)
    } finally {
        f.close()
    }
})
test('6220 returns a genuine empty report for an account without exchange activity', () => {
    const f = fixture()
    try {
        const before = f.state()
        const report = f.call('CSHistoryReport').find((p) => p.id === 6220).data
        assert.deepEqual(report.info, [])
        assert.deepEqual(report.extra_info.award.rewards, [])
        assert.equal(f.state().homeExchange, undefined)
        assert.deepEqual(f.state().player, before.player)
    } finally {
        f.store.close()
    }
})
test('6220 reads persisted financial values and consumes a display notice once without delivering it again', () => {
    const f = fixture()
    try {
        const history = [
            { history_time: 1799900000, profit: 120, settle_num: 3, extra_num: 6 },
            { history_time: 1799800000, profit: 50, settle_num: 1, extra_num: 0 },
        ]
        f.store.transact(f.session.id, 0, (s) => {
            s.homeExchange = {
                history,
                pendingNotice: { rewards: [{ itemtype: 10, itemid: 103, itemnum: 126 }], src: 144 },
            }
        })
        const player = f.state().player
        const first = f.call('CSHistoryReport').find((p) => p.id === 6220).data
        assert.equal(first.info.length, 7)
        assert.deepEqual(
            first.info.filter((row) => row.profit),
            history
                .toSorted((a, b) => a.history_time - b.history_time)
                .map((row) => ({ ...row, history_time: exchangeClock(tables, row.history_time).start })),
        )
        assert.equal(first.extra_info.award.rewards[0].itemnum, 126)
        const second = f.call('CSHistoryReport').find((p) => p.id === 6220).data
        assert.deepEqual(second.info, first.info)
        assert.deepEqual(second.extra_info.award.rewards, [])
        f.call('EnterGame', { open_id: 'exchange-history' }, {})
        assert.deepEqual(f.call('CSHistoryReport').find((p) => p.id === 6220).data.info, first.info)
        assert.deepEqual(f.state().player, player)
    } finally {
        f.store.close()
    }
})
test('failed financial response encoding rolls back notice consumption', () => {
    const f = fixture()
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.homeExchange = { history: [], pendingNotice: { rewards: [{ itemtype: 10, itemid: 103, itemnum: 126 }] } }
        })
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (name, data) {
            if (name === f.protocol.byId.get(6220).rsp) throw Error('injected history encoding failure')
            return encode.call(this, name, data)
        }
        assert.throws(() => f.call('CSHistoryReport'), /injected history/)
        assert.deepEqual(f.state(), before)
        f.protocol.encode = encode
        assert.equal(f.call('CSHistoryReport').find((p) => p.id === 6220).data.extra_info.award.rewards.length, 1)
    } finally {
        f.store.close()
    }
})
