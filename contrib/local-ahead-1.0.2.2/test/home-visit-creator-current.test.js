import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { enterHomeTarget } from '../src/home-visit.js'

const c = configuration(),
    t = new Tables(c.tables),
    p = new Protocol(c.base)

function setup() {
    let now = 1800000000,
        seq = 1
    const store = new Store(':memory:'),
        game = new Game(p, store, t, { clock: () => now })
    const call = (session, name, r) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: p.encode(e.req, r) })
    }
    const login = (openId) => {
        const session = {}
        call(session, 'EnterGame', { open_id: openId })
        return session
    }
    return { store, game, login, call }
}

test('enterHomeTarget accepts only the local owner id', () => {
    assert.equal(enterHomeTarget(0, 7), 7)
    assert.equal(enterHomeTarget(undefined, 7), 7)
    assert.equal(enterHomeTarget(null, 7), 7)
    assert.equal(enterHomeTarget(7, 7), 7)
    for (const [value, code] of [
        [8, ErrorCode.FunctionClosed],
        [0xffffffff, ErrorCode.FunctionClosed],
        [-1, ErrorCode.InvalidArgument],
        [1.5, ErrorCode.InvalidArgument],
        [2 ** 32, ErrorCode.InvalidArgument],
        ['7', ErrorCode.InvalidArgument],
    ]) {
        assert.throws(
            () => enterHomeTarget(value, 7),
            (error) => error.code === code,
            `expected ${value} to fail with ${code}`,
        )
    }
    for (const self of [0, -1, 1.5, 2 ** 32, undefined]) {
        assert.throws(() => enterHomeTarget(7, self), (error) => error.code === ErrorCode.GameConfig)
    }
})

test('EnterHome enters the local home for 0/self and refuses other creator ids', () => {
    const { store, login, call } = setup()
    try {
        const visitor = login('visitor'),
            host = login('host')
        assert.notEqual(visitor.id, host.id)
        call(visitor, 'EnterHome', {})
        call(visitor, 'EnterHome', { creator_id: visitor.id })
        for (const creator_id of [host.id, 0xffffffff]) {
            assert.throws(
                () => call(visitor, 'EnterHome', { creator_id }),
                (error) => error.code === ErrorCode.FunctionClosed,
                `creator ${creator_id} must be refused`,
            )
        }
        const state = store.load(visitor.id).state
        assert.equal(state.world.map_id, Number(t.get('game').find((row) => row.title === 'HOME_ID').value))
    } finally {
        store.close()
    }
})
