import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { ErrorCode } from '../src/error-codes.js'

test('current hero and pet upgrade callbacks see new levels, materials, gold and attributes when the RPC arrives', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        now = 1800000000,
        game = new Game(protocol, store, tables, { clock: () => now })
    let seq = 1,
        petGuid
    const call = (name, data) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
        },
        state = () => store.load(session.id).state,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        call('EnterGame', { open_id: 'solo-current-upgrade-callback' })
        const species = tables
            .get('pet')
            .find((row) => tables.find('template_value', row.id) && petModelEligibility(tables, row.id).eligible)
        store.transact(session.id, 0, (draft) => {
            grantRewards(tables, draft, [
                { itemtype: 10, itemid: 2, itemnum: 1000 },
                { itemtype: 3, itemid: 400000, itemnum: 2 },
                { itemtype: 3, itemid: 402000, itemnum: 2 },
            ])
            petGuid = createPets(tables, draft, species.id, 1, 1001, (min, max) => (max === undefined ? 0 : min))[0]
                .guid
        })
        const initial = state(),
            hero = initial.player.heros_info.heros[0],
            heroes = new Map(initial.player.heros_info.heros.map((row) => [row.guid, { ...row }])),
            pets = new Map(initial.pets.map((row) => [row.guid, { ...row }])),
            items = new Map(initial.player.sbag_infos.items.map((row) => [row.guid, { ...row }]))
        let gold = initial.player.basic_info.gold
        const consume = (packets, responseId, guid, material, expectedGold) => {
            const attributes = new Set()
            let callback = false
            for (const packet of packets) {
                const name = protocol.byId.get(packet.id).name,
                    data = decode(packet)
                if (name === 'CSProtoSyncPlayerData') {
                    if (data.basic_info?.gold !== undefined) gold = data.basic_info.gold
                    for (const row of data.sbag_infos?.items ?? [])
                        items.set(row.guid, { ...items.get(row.guid), ...row })
                    for (const row of data.heros_info?.heros ?? [])
                        heroes.set(row.guid, { ...heroes.get(row.guid), ...row })
                }
                if (name === 'CSProtoPetInfoSync')
                    for (const row of data.pet_infos?.pets ?? []) pets.set(row.guid, { ...pets.get(row.guid), ...row })
                if (name === 'CSProtoHeroAttrInfoSync') for (const row of data.heros) attributes.add(row.hero_guid)
                if (packet.id === responseId) {
                    callback = true
                    assert.equal(
                        responseId === 6001 ? heroes.get(guid).hero_lv : pets.get(guid).lv,
                        6,
                        'Current success callbacks read their Store immediately; later pushes are too late',
                    )
                    assert.equal(
                        [...items.values()]
                            .filter((row) => row.itemid === material)
                            .reduce((n, row) => n + row.itemnum, 0),
                        1,
                    )
                    assert.equal(gold, expectedGold)
                    assert(attributes.has(guid), 'The property cache must be refreshed before the result page callback')
                }
            }
            assert(callback)
        }
        const before = state(),
            publisher = game.packet
        const reject = (name, request, code) => {
            assert.throws(
                () => call(name, request),
                (err) => err.code === code,
            )
            assert.deepEqual(state(), before)
        }
        const heroRequest = { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 3 }] }
        const petRequest = { pet_id: petGuid, items: [{ item_id: 402000, item_num: 3 }] }
        reject('LvUpHero', heroRequest, ErrorCode.HeroLvItemLack)
        reject('LvUpPet', petRequest, ErrorCode.PetLvItemLack)
        reject('LvUpPet', { pet_id: petGuid, items: [] }, ErrorCode.PetLvItemSizeInvilid)
        reject('LvUpPet', { pet_id: petGuid, items: heroRequest.items }, ErrorCode.PetLvItemInvilid)
        reject('LvUpHero', { hero_id: hero.guid, items: petRequest.items }, ErrorCode.UnitLvUpItem)
        reject('LvUpPet', { ...petRequest, pet_id: '0' }, ErrorCode.PetNotExist)
        reject('LvUpHero', { ...heroRequest, hero_id: '0' }, ErrorCode.HeroNotExist)
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoHeroAttrInfoSync') throw Error('injected-level-callback-attributes')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(
                () => call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] }),
                /injected-level-callback-attributes/,
            )
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before, 'Pre-response encoding failure must not save a paid upgrade')
        consume(
            call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] }),
            6001,
            hero.guid,
            400000,
            initial.player.basic_info.gold - 20,
        )
        consume(
            call('LvUpPet', { pet_id: petGuid, items: [{ item_id: 402000, item_num: 1 }] }),
            6509,
            petGuid,
            402000,
            initial.player.basic_info.gold - 20,
        )
    } finally {
        store.close()
    }
})
