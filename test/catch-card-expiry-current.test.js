import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function setup(t) {
    const f = petModelFixture('expiry-session')
    t.after(() => f.store.close())
    const { call, game, protocol, state, store, session, tables } = f
    let time = game.clock() * 1000
    game.clock = () => Math.floor(time / 1000)
    game.arenaClockMs = () => time
    store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
    call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    call('MapLoadFinish')
    const item_id = 1000001
    call('GMCommand', modelCommand('give', [3, item_id, 4]))
    const stock = () =>
        state()
            .player.sbag_infos.items.filter((x) => x.itemid === item_id)
            .reduce((s, r) => s + r.itemnum, 0)
    const read = (packets, id) =>
        packets.filter((x) => x.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload))
    const reserve = (client_param) =>
        read(call('CatchPetCard', { item_id, is_create: true, client_param }), 11223)[0].catch_key
    const cancel = (catch_key) => read(call('CatchPetCard', { item_id, is_create: false, catch_key }), 11223)[0].item_id
    const tick = () => game.tick(session.id, session)
    return { ...f, item_id, stock, read, reserve, cancel, tick, advance: (ms) => (time += ms) }
}

test('11225 refunds after thirty unpaused seconds, rolls back a failed notification and ignores a late cancellation', (t) => {
    const { stock, reserve, cancel, tick, read, advance, call, protocol, state, item_id } = setup(t)
    const before = stock(),
        key = reserve('111')
    advance(12000)
    call('GamePause', { operate: true, game_time: '1' })
    advance(61000)
    assert.deepEqual(read(tick(), 11225), [])
    call('GamePause', { operate: false, game_time: '2' })
    advance(17999)
    assert.equal(stock(), before - 1)
    assert.deepEqual(read(tick(), 11225), [])
    advance(1)
    const encode = protocol.encode
    protocol.encode = function (schema, ...args) {
        if (schema === this.byId.get(11225).rsp) throw Error('expiry codec')
        return encode.call(this, schema, ...args)
    }
    try {
        assert.throws(tick, /expiry codec/)
    } finally {
        protocol.encode = encode
    }
    assert.equal(state().petCatchCards[key].state, 'reserved')
    assert.equal(stock(), before - 1)
    const out = tick()
    assert.deepEqual(read(out, 11225), [{ catch_key: key, item_id }])
    const bag = out.findIndex(
        (p) =>
            p.id === 5008 &&
            protocol
                .decode(protocol.byId.get(5008).rsp, p.payload)
                .sbag_infos?.items.some((x) => x.itemid === item_id && x.itemnum === before),
    )
    assert(bag >= 0 && bag < out.findIndex((p) => p.id === 11225))
    assert.equal(stock(), before)
    assert.equal(cancel(key), 0)
    assert.deepEqual(read(tick(), 11225), [])
    assert.equal(stock(), before)
})

test('11225 keeps staggered throws separate and refunds the remaining card on map change only', (t) => {
    const { stock, reserve, read, tick, call, state, item_id, advance, cancel } = setup(t)
    const before = stock(),
        first = reserve('111')
    advance(2500)
    const second = reserve('222')
    assert.equal(reserve('222'), second)
    const discarded = reserve('333')
    assert.equal(cancel(discarded), item_id)
    advance(27500)
    assert.throws(() => call('CatchPet', { item_id, catch_key: first, tar_id: '216172782118284057', day_weather: 4 }), {
        code: ErrorCode.CatchParamErr,
    })
    assert.deepEqual(read(tick(), 11225), [{ catch_key: first, item_id }])
    assert.equal(stock(), before - 1)
    assert.deepEqual(read(call('GMCommand', modelCommand('tp', [10045])), 11225), [])
    const moved = call('GMCommand', modelCommand('tp', [25100]))
    assert.equal(state().world.map_id, 251)
    assert.deepEqual(read(moved, 11225), [{ catch_key: second, item_id }])
    assert.equal(stock(), before)
    assert.equal(cancel(second), 0)
    advance(60000)
    assert.deepEqual(read(tick(), 11225), [])
    assert.equal(stock(), before)
})
