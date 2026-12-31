import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { capturedExchangeBoard } from '../src/home-exchange-orders.js'
import { capturedExchangeMarket } from '../src/home-exchange.js'
import { grantRewards } from '../src/rewards.js'

test('6228 capture keeps older bands and duplicate offers distinct, settles once and honors the 6219 forecast', (t) => {
    const f = petModelFixture('trade-source')
    t.after(() => f.store.close())
    const { game, protocol, tables, store } = f
    let now = 1797342616
    game.clock = () => now
    const source = {}
    f.call('EnterGame', { open_id: 'trade-original' }, source)
    store.transact(source.id, 0, (s) => {
        s.player.basic_info.lv = 38
        s.home.level = 19
        grantRewards(tables, s, [{ itemtype: 3, itemid: 351000, itemnum: 90 }])
    })
    // Subset of the 15 offers at 20261215214826:7, including both occurrences of 1112043.
    const base = {
        start_time: 1797278400,
        end_time: 1797364800,
        refresh_times: 2,
        order_guid: [
            { guid: 3, order_id: 1121039 },
            { guid: 15, order_id: 1112043 },
            { guid: 19, order_id: 1112043 },
            { guid: 23, order_id: 1103017 },
        ],
    }
    const tag = [120, 127, 115]
    const cinfo = tables
        .get('home_exchange_item')
        .filter((r) => r.Tag.split('|').some((n) => tag.includes(Number(n))))
        .map((r) => ({ objid: r.id, isupper: true, percent: 35 }))
    assert.equal(cinfo.length, 84)
    const news = { nowEventId: 20002, NextEventId: 20003, tag, cinfo }
    const frames = f.call('EnterGame', { open_id: 'trade-original' }, {}).filter((p) => ![6219, 6228].includes(p.id))
    frames.push(
        game.packet(6228, { order_board: { base } }),
        game.packet(6219, news),
        game.packet(6228, { history: { info: [] } }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const openId = 'trade-copy'
    const { state, uid, skipped } = captureState({ tables, game, capture, openId, now })
    assert.equal(
        skipped.some((x) => x.startsWith('交易站')),
        false,
    )
    assert.deepEqual(state.homeExchange.box, [])
    assert.deepEqual(state.homeExchange.history, [])
    assert.equal(state.homeExchange.orderReceipts, undefined)
    assert.equal(
        capturedExchangeBoard(tables, state, now, { ...base, order_guid: [base.order_guid[0], base.order_guid[0]] }),
        undefined,
    )
    assert.equal(
        capturedExchangeBoard(tables, state, now, { ...base, order_guid: [{ guid: 99, order_id: 1000001 }] }),
        undefined,
    )
    assert.equal(capturedExchangeMarket(tables, state, now, { ...news, cinfo: cinfo.slice(1) }), undefined)
    assert.equal(capturedExchangeBoard(tables, state, base.end_time, base), undefined)
    const session = {}
    store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload))
    const login = f.call('EnterGame', { open_id: openId }, session)
    assert.deepEqual(read(login, 6228).find((x) => x.order_board).order_board.base, base)
    const [market] = read(login, 6219)
    assert.deepEqual([market.nowEventId, market.NextEventId, market.cinfo.length], [20002, 20003, 84])
    const submit = () => read(f.call('CSFinishOrder', { order_guid: 15 }, session), 6227)[0]
    const result = submit()
    assert.ok(result.rewards.length)
    assert.deepEqual(
        result.base.order_guid,
        base.order_guid.filter((r) => r.guid !== 15),
    )
    assert.deepEqual(submit().rewards, [])
    const saved = () => store.load(session.id).state
    assert.equal(
        saved()
            .player.sbag_infos.items.filter((r) => r.itemid === 351000)
            .reduce((n, r) => n + r.itemnum, 0),
        0,
    )
    assert.deepEqual(Object.keys(saved().homeExchange.orderReceipts), ['15'])
    const refresh = read(f.call('CSRefrshOneOrder', { order_guid: 3 }, session), 6226)[0].base
    assert.equal(refresh.refresh_times, 1)
    assert.notEqual(refresh.order_guid.find((x) => x.guid === 3).order_id, 1121039)
    now = base.end_time
    const tick = game.tick(session.id, session)
    assert.equal(read(tick, 6219)[0].nowEventId, 20003)
    const tomorrow = read(tick, 6228).find((x) => x.order_board).order_board.base
    assert.equal(tomorrow.refresh_times, 1)
    assert.equal(tomorrow.order_guid.length, 7)
    assert.deepEqual(tomorrow.order_guid.slice(0, 3), refresh.order_guid)
    assert.deepEqual(
        tomorrow.order_guid.slice(3).map((x) => x.guid),
        [24, 25, 26, 27],
    )
})
