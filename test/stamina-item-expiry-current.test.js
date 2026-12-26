import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Game } from '../src/game.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { modelCommand } from './pet-model-fixture.js'
import { staminaItemDeadline } from '../src/stamina-item-lifetime.js'
import { setStamina } from '../src/stamina.js'

function fixture(t, account) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables, { timedStaminaItems: true }),
        p = new Protocol(cfg.base),
        store = new Store(':memory:', { layoutVersion: 5 })
    t.after(() => store.close())
    let now = 1797342506,
        seq = 0,
        session
    const game = new Game(p, store, tables, { clock: () => now })
    const call = (key, data = {}) => {
        const entry = p.byName.get('CSProto' + key)
        return game.dispatch(session, {
            id: entry.id,
            seq: ++seq,
            payload: entry.req ? p.encode(entry.req, data) : Buffer.alloc(0),
        })
    }
    const read = (out, id) => p.decode(p.byId.get(id).rsp, out.find((r) => r.id === id).payload)
    const login = () => {
        session = {}
        return call('EnterGame', { open_id: account })
    }
    login()
    const state = () => store.load(session.id).state
    return {
        p,
        tables,
        call,
        login,
        read,
        state,
        edit: (fn) => store.transact(session.id, 0, fn),
        tick: () => game.tick(session.id, session),
        time: (v) => (now = v),
        give: (id, n) => call('GMCommand', modelCommand('give', [3, id, n])),
        items: (id) => state().player.sbag_infos.items.filter((r) => r.itemid === id && r.itemnum > 0),
        stamina: () => Number(state().player.attr_infos.attrs.find((r) => r.attr_id === 3).attr_val),
    }
}

test('monthly 18021 keeps weekly deadlines on 5008 only and spends the earliest dated stack first', (t) => {
    const f = fixture(t, 'monthly-dated-stacks')
    assert.equal(staminaItemDeadline(f.tables, 100010, 1797342506), 1798401600)
    assert.equal(staminaItemDeadline(f.tables, 100012, 1797342506), 1799006400)
    assert.equal(staminaItemDeadline(f.tables, 100010, 1797796800), 1798401600)
    assert.equal(staminaItemDeadline(f.tables, 100010, 1797796801), 1799006400)
    f.edit((s) => {
        s.monthlyCard = { purchase_sdk_id: 5001, config_id: 5001, end_time: 1798315200, claim_until: 1797278400 }
        s.player.sbag_infos.items.push({ guid: '8123', itemtype: 3, itemid: 100010, itemnum: 5 })
        setStamina(f.tables, s, 100, 1797342506)
    })
    const received = f.call('MonthlyCardReward')
    const reward = f.read(received, 18021).rewards.find((r) => r.itemid === 100010)
    assert.equal(reward.deadtime ?? 0, 0)
    const dated = f.read(received, 5008).sbag_infos.items.find((r) => r.itemid === 100010 && r.deadtime)
    assert.equal(dated.deadtime, 1798401600)
    assert.notEqual(dated.guid, '8123')
    assert.equal(f.state().nextStaminaItemExpiry, dated.deadtime)
    f.time(1797364800)
    f.call('MonthlyCardReward')
    assert.equal(f.items(100010).find((r) => r.guid === dated.guid).itemnum, 2)
    f.call('UseItem', { itemid: 100010, num: 1 })
    assert.equal(f.items(100010).find((r) => r.guid === dated.guid).itemnum, 1)
    assert.equal(f.items(100010).find((r) => r.guid === '8123').itemnum, 5)
    f.time(1797796801)
    f.call('MonthlyCardReward')
    assert.deepEqual(
        f
            .items(100010)
            .map((r) => r.deadtime ?? 0)
            .sort((a, b) => a - b),
        [0, 1798401600, 1799006400],
    )
    f.time(1798401600)
    const login = f.login()
    assert.equal(f.read(login, 5106).rewards.rewards[0].itemnum, 60)
    assert.deepEqual(
        f
            .items(100010)
            .map((r) => r.deadtime ?? 0)
            .sort((a, b) => a - b),
        [0, 1799006400],
    )
    const after = f.stamina()
    assert(!f.login().some((p) => p.id === 5106))
    assert.equal(f.stamina(), after)
})

test('5106 timed stamina replacement rolls back failed encoding, credits once and retains future and permanent stacks', (t) => {
    const f = fixture(t, 'stamina-expiry-tick')
    f.edit((s) => setStamina(f.tables, s, 990, 1797342506))
    f.give(100000, 1)
    f.give(100011, 2)
    f.give(100012, 3)
    assert.equal(f.items(100000)[0].deadtime ?? 0, 0)
    const due = f.items(100011)[0]
    assert.equal(due.deadtime, 1798401600)
    f.time(due.deadtime - 1)
    assert(!f.tick().some((p) => p.id === 5106))
    f.time(due.deadtime)
    const before = structuredClone(f.state()),
        encode = f.p.encode
    try {
        f.p.encode = function (name, ...args) {
            if (name === f.p.byId.get(5106).rsp) throw Error('expiry-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(f.tick, /expiry-codec/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.p.encode = encode
    }
    const packets = f.tick()
    const notice = f.read(packets, 5106)
    assert.equal(notice.expire_items.length, 1)
    assert.equal(notice.expire_items[0].guid, due.guid)
    assert.equal(notice.expire_items[0].itemnum, 2)
    assert.equal(notice.rewards.rewards[0].itemnum, 120)
    assert(packets.findIndex((p) => p.id === 5008) < packets.findIndex((p) => p.id === 5106))
    assert.equal(f.read(packets, 5008).sbag_infos.items.find((i) => i.guid === due.guid).itemnum, 0)
    assert.equal(f.stamina(), 1110)
    assert.equal(f.items(100011).length, 0)
    assert.equal(f.items(100012)[0].itemnum, 3)
    assert.equal(f.state().nextStaminaItemExpiry, 1799006400)
    assert(!f.tick().some((p) => p.id === 5106))
    assert(!f.login().some((p) => p.id === 5106))
    assert.equal(f.stamina(), 1110)
    // An imported amount that cannot be represented must not lock the account.
    f.edit((s) => {
        s.player.sbag_infos.items.find((item) => item.itemid === 100012).itemnum = 40000000
    })
    f.time(1799006400)
    assert(!f.login().some((p) => p.id === 5106))
    assert.equal(f.items(100012)[0].itemnum, 40000000)
    assert.equal(f.stamina(), 1110)
})
