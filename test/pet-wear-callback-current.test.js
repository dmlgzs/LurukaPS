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

test('current6011 and quick formation handovers publish both bindings, groups and attributes before success', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1,
        p,
        q
    const state = () => store.load(session.id).state,
        call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        call('EnterGame', { open_id: 'solo-current-pet-wear-callback' })
        call('EnterHome')
        store.transact(session.id, 0, (draft) => {
            grantRewards(tables, draft, [{ itemtype: 1, itemid: 107002, itemnum: 1 }])
            const species = tables
                .get('pet')
                .find((row) => tables.find('template_value', row.id) && petModelEligibility(tables, row.id).eligible)
            ;[p, q] = createPets(tables, draft, species.id, 3, 1001, (min, max) => (max === undefined ? 0 : min)).map(
                (pet) => pet.guid,
            )
        })
        call('EnterHome')
        const first = state().player.heros_info.heros[0].guid,
            second = state().player.heros_info.heros.find((hero) => hero.conf_id === 107002).guid,
            heroes = new Map(state().player.heros_info.heros.map((row) => [row.guid, { ...row }])),
            pets = new Map(state().pets.map((row) => [row.guid, { ...row }])),
            groups = new Map()
        const consume = (packets, id, expected) => {
            let called = false
            const attrs = new Set()
            for (const packet of packets) {
                const name = protocol.byId.get(packet.id).name,
                    data = decode(packet)
                if (name === 'CSProtoSyncPlayerData') {
                    for (const row of data.heros_info?.heros ?? [])
                        heroes.set(row.guid, { ...heroes.get(row.guid), ...row })
                    for (const manager of data.group_mgrs ?? []) {
                        if (manager.type === 1)
                            assert.equal(
                                manager.src,
                                1,
                                'Home changes save exploration metadata without reloading the home avatar',
                            )
                        for (const group of manager.groups ?? []) groups.set(`${manager.type}:${group.id}`, group)
                    }
                }
                if (name === 'CSProtoPetInfoSync')
                    for (const row of data.pet_infos?.pets ?? []) pets.set(row.guid, { ...pets.get(row.guid), ...row })
                if (name === 'CSProtoHeroAttrInfoSync') for (const row of data.heros) attrs.add(row.hero_guid)
                if (packet.id === id) {
                    called = true
                    for (const [hero, pet] of expected) {
                        assert.equal(heroes.get(hero).pet_id, pet, 'ACK must observe the new hero binding')
                        if (pet !== '0') {
                            assert.equal(pets.get(pet).hero_id, hero)
                            assert.equal(pets.get(pet).work_status ?? 0, 0)
                            assert(attrs.has(pet))
                        }
                        const slot = [...groups.values()]
                            .flatMap((group) => group.heros)
                            .find((slot) => slot.hero_id === hero)
                        assert(slot && slot.pet_id === pet, 'Normal formation mirrors must be current too')
                    }
                }
            }
            assert(called)
        }
        consume(
            call('PetStationInHomeHub', { pet_guid: p, type: 0 }),
            protocol.byName.get('CSProtoPetStationInHomeHub').id,
            [],
        )
        const before = state(),
            publisher = game.packet
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoHeroAttrInfoSync') throw Error('injected-wear-attributes')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => call('WearPet', { hero_guid: first, pet_guid: p }), /injected-wear-attributes/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before)
        consume(call('WearPet', { hero_guid: first, pet_guid: p }), 6011, [[first, p]])
        assert(!state().home.stationPets.includes(p))
        assert.equal(state().pets.find((pet) => pet.guid === p).work_status, 0)
        consume(
            call('PetStationInHomeHub', { pet_guid: q, type: 0 }),
            protocol.byName.get('CSProtoPetStationInHomeHub').id,
            [],
        )
        consume(
            call('QuickChangeGroupInfo', {
                type: 1,
                id: 1,
                infos: [
                    { hero_guid: first, pet_guid: p },
                    { hero_guid: second, pet_guid: q },
                ],
            }),
            5981,
            [
                [first, p],
                [second, q],
            ],
        )
        assert(!state().home.stationPets.includes(q))
        const swap = (a, b) => {
            const construction = []
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoPetInfoSync')
                    construction.push(['profiles', data.pet_infos.pets.map((row) => row.guid)])
                if (name === 'CSProtoHeroAttrInfoSync')
                    construction.push(['actors', data.heros.map((row) => row.hero_guid)])
                return publisher.call(this, name, data, ...args)
            }
            try {
                consume(
                    call('QuickChangeGroupInfo', {
                        type: 1,
                        id: 1,
                        infos: [
                            { hero_guid: first, pet_guid: a },
                            { hero_guid: second, pet_guid: b },
                        ],
                    }),
                    5981,
                    [
                        [first, a],
                        [second, b],
                    ],
                )
                assert.deepEqual(construction, [
                    ['profiles', [p, q]],
                    ['actors', [first, second, p, q]],
                ])
            } finally {
                game.packet = publisher
            }
        }
        swap(q, p)
        swap(p, q)
        consume(call('WearPet', { hero_guid: first, pet_guid: q }), 6011, [
            [first, q],
            [second, '0'],
        ])
        consume(call('WearPet', { hero_guid: first, pet_guid: '0' }), 6011, [
            [first, '0'],
            [second, '0'],
        ])
        assert.equal(state().pets.find((pet) => pet.guid === q).hero_id, '0')
    } finally {
        store.close()
    }
})
