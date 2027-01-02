import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import {
    addBuildTechnologyExp,
    grantProductionTechnologyExp,
    parseTechnologyExp,
} from '../src/home-technology-exp.js'

const c = configuration(),
    t = new Tables(c.tables),
    p = new Protocol(c.base)

function setup() {
    let now = 1800000000,
        seq = 1
    const store = new Store(':memory:'),
        game = new Game(p, store, t, { clock: () => now }),
        session = {}
    const call = (name, r) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: p.encode(e.req, r) })
    }
    call('EnterGame', { open_id: 'tech-exp' })
    store.transact(session.id, 0, (s) => {
        s.player.basic_info.lv = 6
        s.player.sbag_infos.items = [{ itemid: 300000, itemnum: 90 }]
    })
    call('HomeTechnologyLevelUp', { type: 1, subType: 11005 })
    return {
        store,
        game,
        session,
        call,
        advance: (n) => {
            now += n
        },
    }
}

const recipe = 302001 // products.302001.technologyExp = "1#10001", time 3s

test('claimed production output accumulates products.technologyExp on the build', () => {
    const { store, session, call, advance } = setup()
    try {
        call('ProductStart', { build_guid: 1, product_id: recipe, count: 2 })
        advance(6)
        const packets = call('ProductFinish', { guid: 1, is_all: true })
        const finish = p.decode('SCProductFinish', packets.find((packet) => packet.id === 6111).payload)
        assert.deepEqual(finish.build.tech_exp, [{ type: 1, exp: 20002 }])
        const build = store.load(session.id).state.home.builds[0]
        assert.deepEqual(build.tech_exp, [{ type: 1, exp: 20002 }])
    } finally {
        store.close()
    }
})

test('partial claims add only the claimed output and stay cumulative', () => {
    const { store, session, call, advance } = setup()
    try {
        call('ProductStart', { build_guid: 1, product_id: recipe, count: 3 })
        advance(4)
        call('ProductFinish', { guid: 1, product_guids: [1] })
        assert.deepEqual(store.load(session.id).state.home.builds[0].tech_exp, [{ type: 1, exp: 10001 }])
        advance(2)
        call('ProductFinish', { guid: 1, product_guids: [1] })
        assert.deepEqual(store.load(session.id).state.home.builds[0].tech_exp, [{ type: 1, exp: 20002 }])
    } finally {
        store.close()
    }
})

test('technology exp parsing and overflow are explicit', () => {
    assert.deepEqual(parseTechnologyExp(undefined), [])
    assert.deepEqual(parseTechnologyExp(''), [])
    assert.deepEqual(parseTechnologyExp('1#10001|2#5'), [
        { type: 1, exp: 10001 },
        { type: 2, exp: 5 },
    ])
    for (const bad of ['1', '1#0', '0#1', '1#x', '-1#1', '1#-1', '1#10001|1#2', '1#10001#2', '1#4294967296']) {
        assert.throws(() => parseTechnologyExp(bad), (error) => error.code === ErrorCode.GameConfig, bad)
    }
    const build = { tech_exp: [{ type: 1, exp: 0xffffffff }] }
    assert.throws(
        () => addBuildTechnologyExp(build, [{ type: 1, exp: 1 }]),
        (error) => error.code === ErrorCode.GameConfig,
    )
    assert.deepEqual(build.tech_exp, [{ type: 1, exp: 0xffffffff }])
    assert.equal(addBuildTechnologyExp(build, []), false)
    assert.deepEqual(build.tech_exp, [{ type: 1, exp: 0xffffffff }])
})

test('accessory recipes read accessory_product and unknown recipes fail', () => {
    const tables = {
        find: (name, id) =>
            name === 'accessory_product' && id === 9 ? { technologyExp: '2#3|4#1' } : undefined,
    }
    const build = {}
    assert.equal(grantProductionTechnologyExp(tables, build, new Map([[9, 2]]), 'accessory_product'), true)
    assert.deepEqual(build.tech_exp, [
        { type: 2, exp: 6 },
        { type: 4, exp: 2 },
    ])
    assert.throws(
        () => grantProductionTechnologyExp(tables, {}, new Map([[9, 1]])),
        (error) => error.code === ErrorCode.GameConfig,
    )
})
