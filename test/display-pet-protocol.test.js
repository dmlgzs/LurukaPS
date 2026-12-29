import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'
import { petModelFixture } from './pet-model-fixture.js'

test('6138 persists four-slot pet showcase separately from heroes and rejects invalid or foreign selections atomically', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, data) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    const state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'display-pet' })
        const hero = state().player.heros_info.heros[0]
        call('ChangeShowHero', { hero: [{ hero_id: hero.guid, pos: 1 }] })
        const beforeHeroes = structuredClone(state().player.basic_info.info.hero)
        store.transact(session.id, 0, (s) => grantRewards(tables, s, [{ itemtype: 5, itemid: 500399, itemnum: 4 }]))
        const pets = state().pets.slice(-4)
        const packets = call('ChangeShowPet', {
            pet: pets.map((pet, i) => ({ pet_guid: pet.guid, pos: i + 1 })).reverse(),
        })
        assert.equal(packets.at(-1).id, 6138)
        assert.ok(packets.slice(0, -1).some((packet) => packet.id === protocol.byName.get('CSProtoSyncPlayerData').id))
        const shown = state().player.basic_info.info.pet
        assert.deepEqual(
            shown,
            pets.map((pet, i) => ({
                guid: pet.guid,
                id: pet.config_id,
                lv: pet.lv,
                pos: i + 1,
                rank: pet.rank ?? 0,
                special: pet.special ?? 0,
                color: pet.color ?? 0,
                colorful: pet.colorful ?? 0,
                grade: pet.grade ?? 0,
                soul_link_level: String(pet.soul_link_level ?? 0),
            })),
        )
        assert.deepEqual(store.publicProfiles(-1).find((profile) => profile.id === session.id).info.pet, shown)
        for (const pet of [
            [{ pet_guid: pets[0].guid, pos: 0 }],
            [{ pet_guid: pets[0].guid, pos: 5 }],
            [
                { pet_guid: pets[0].guid, pos: 1 },
                { pet_guid: pets[1].guid, pos: 1 },
            ],
            [
                { pet_guid: pets[0].guid, pos: 1 },
                { pet_guid: pets[0].guid, pos: 2 },
            ],
        ]) {
            const before = structuredClone(state())
            assert.throws(() => call('ChangeShowPet', { pet }))
            assert.deepEqual(state(), before)
        }
        assert.throws(
            () => call('ChangeShowPet', { pet: [{ pet_guid: '99999999', pos: 1 }] }),
            (error) => error.code === ErrorCode.PetNotExist,
        )
        const enter = protocol.byName.get('CSProtoEnterGame')
        game.dispatch({}, { id: enter.id, seq: seq++, payload: protocol.encode(enter.req, { open_id: 'display-pet' }) })
        assert.deepEqual(state().player.basic_info.info.pet, shown)
        call('ChangeShowPet', { pet: [] })
        assert.deepEqual(state().player.basic_info.info.pet, [])
        assert.deepEqual(state().player.basic_info.info.hero, beforeHeroes)
    } finally {
        store.close()
    }
})

test('6138 keeps slots current after 6509, 6512 and a cold login without shifting other displays', (t) => {
    const f = petModelFixture('display-pet-growth')
    t.after(() => f.store.close())
    const [guid, other] = f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.lv = 40
        syncLinkPower(f.tables, s)
        grantRewards(f.tables, s, [
            { itemtype: 5, itemid: 500399, itemnum: 2 },
            { itemtype: 3, itemid: 402001, itemnum: 1 },
        ])
        const [pet, other] = s.pets.slice(-2)
        pet.lv = 24
        pet.exp = 135
        pet.is_lock = false
        return [pet.guid, other.guid]
    })
    f.call('ChangeShowPet', {
        pet: [
            { pet_guid: guid, pos: 2 },
            { pet_guid: other, pos: 4 },
        ],
    })
    const shown = () => f.state().player.basic_info.info.pet
    const saved = structuredClone(shown()[1])
    const delta = (packets, id) => {
        const packet = packets.find(
            (p) => p.id === 5008 && f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload).basic_info?.info,
        )
        assert.ok(packet && packets.indexOf(packet) < packets.findIndex((p) => p.id === id))
        return f.protocol.decode(f.protocol.byId.get(5008).rsp, packet.payload).basic_info.info.pet
    }
    const level = f.call('LvUpPet', { pet_id: guid, items: [{ item_id: 402001, item_num: 1 }] })
    assert.equal(shown()[0].lv, 25)
    assert.deepEqual(delta(level, 6509), shown())
    assert.deepEqual(delta(f.call('DelPet', { pet_list: [guid] }), 6512), [saved])
    assert.deepEqual(shown(), [saved])
    f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.info.pet = [
            { ...saved, guid, pos: 2 },
            { ...saved, lv: 77 },
        ]
    })
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const entry = f.protocol.decode(f.protocol.byId.get(5001).rsp, login.find((p) => p.id === 5001).payload)
    assert.deepEqual(entry.data.basic_info.info.pet, [saved])
    assert.deepEqual(shown(), [saved])
})
