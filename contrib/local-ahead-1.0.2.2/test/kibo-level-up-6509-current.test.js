import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { maximumLevel } from '../src/handlers/progression.js'

// 6509 CSProtoLvUpPet：progression.js 用 on(`LvUp${kind}`) 注册。这里直接走协议，
// 证明 handler 不是空壳：拥有校验 / 材料消耗 / 等级上限 / 属性同步 / 正确响应。
const c = configuration(),
    protocol = new Protocol(c.base),
    tables = new Tables(c.tables)

function setup() {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, r) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: protocol.encode(e.req, r) })
    }
    call('EnterGame', { open_id: 'f052' })
    for (const command of ['gold 100', 'item 402000 5', 'give 5 500001 1'])
        call('GMCommand', { command: Buffer.from(command).toString('base64') })
    return { store, game, session, call }
}

const bag = (state, id) => state.player.sbag_infos.items.find((i) => i.itemid === id)?.itemnum ?? 0

test('6509 LvUpPet levels an owned pet, consumes materials and syncs', () => {
    const { store, session, call } = setup()
    try {
        const pet = store.load(session.id).state.pets[0]
        const packets = call('LvUpPet', { pet_id: pet.guid, items: [{ item_id: 402000, item_num: 1 }] })
        const s = store.load(session.id).state
        assert.equal(s.pets[0].lv, 6)
        assert.equal(s.pets[0].exp, 0)
        assert.equal(bag(s, 402000), 4)
        const ids = packets.map((p) => p.id)
        assert(ids.includes(6509), 'missing 6509 Rewards ACK')
        assert(ids.includes(6517), 'missing pet info sync')
    } finally {
        store.close()
    }
})

test('6509 LvUpPet rejects insufficient materials without changing state', () => {
    const { store, session, call } = setup()
    try {
        const pet = store.load(session.id).state.pets[0]
        const before = store.load(session.id)
        assert.throws(() => call('LvUpPet', { pet_id: pet.guid, items: [{ item_id: 402000, item_num: 99 }] }))
        assert.deepEqual(store.load(session.id), before)
    } finally {
        store.close()
    }
})

test('6509 LvUpPet rejects a pet at the level cap and keeps materials', () => {
    const { store, session, call } = setup()
    try {
        const cap = maximumLevel(tables.get('pet_level'),
            store.load(session.id).state.player.basic_info.lv)
        store.transact(session.id, 0, (s) => {
            s.pets[0].lv = cap
            s.pets[0].exp = 0
        })
        const before = store.load(session.id)
        assert.throws(
            () => call('LvUpPet', { pet_id: before.state.pets[0].guid, items: [{ item_id: 402000, item_num: 1 }] }),
            /cap/,
        )
        assert.deepEqual(store.load(session.id), before)
    } finally {
        store.close()
    }
})

test('6509 LvUpPet rejects a pet that is not owned', () => {
    const { store, session, call } = setup()
    try {
        assert.throws(
            () => call('LvUpPet', { pet_id: '999999', items: [{ item_id: 402000, item_num: 1 }] }),
            /not owned/i,
        )
    } finally {
        store.close()
    }
})

test('6509 LvUpPet aggregates duplicate rows into one cost', () => {
    const { store, session, call } = setup()
    try {
        const pet = store.load(session.id).state.pets[0]
        call('LvUpPet', {
            pet_id: pet.guid,
            items: [
                { item_id: 402000, item_num: 1 },
                { item_id: 402000, item_num: 1 },
            ],
        })
        const s = store.load(session.id).state
        assert.equal(bag(s, 402000), 3)
        assert(s.pets[0].lv >= 7)
    } finally {
        store.close()
    }
})
