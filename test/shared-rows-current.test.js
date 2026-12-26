import assert from 'node:assert/strict'
import test from 'node:test'
import { syncBattle } from '../src/battle.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { copyData, freezeData } from '../src/plain-data.js'
import { Tables } from '../src/player.js'
import { EncodedMessage } from '../src/protocol-encoder.js'
import { Protocol } from '../src/protocol.js'
import { editPets, managePets, petView, editedPetProfiles, petDelta } from '../src/roster-draft.js'
import { createPets } from '../src/pets.js'
import { sharedRow } from '../src/shared-rows.js'
import { Store } from '../src/store.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    now = 1797359061,
    rsp = (name) => protocol.byName.get(name).rsp

test('permanent pet allocation appends only new profiles and preserves existing slot edits', () => {
    const state = { player: { basic_info: { id: 17 } }, pets: [], petBoxes: [], recordPets: [], petCatalogVersion: 2 }
    createPets(tables, state, 500023, 2)
    const before = freezeData(state.pets)
    let copies = 0
    const finish = managePets(state, (value) => {
        copies++
        return copyData(value)
    })
    editPets(
        state,
        (p) => p.guid === before[1].guid,
        (p) => {
            p.is_lock = true
        },
    )
    const created = createPets(tables, state, 500023, 2)
    created[0].catch_item = 1000002
    const last = createPets(tables, state, 500023, 1)[0]
    assert.equal(copies, 1)
    assert.equal(editedPetProfiles(state), undefined)
    assert.equal(petView(state)[0], before[0])
    assert.equal(petView(state)[2], created[0])
    assert.equal(new Set(petView(state).map((p) => p.guid)).size, 5)
    assert.equal(last.box_id, 105)
    finish()
    assert.deepEqual([...petDelta(before, state.pets)], [1, 2, 3, 4])
    assert.equal(state.pets[1].is_lock, true)
    assert.equal(state.pets[2].catch_item, 1000002)
    assert.equal(before.length, 2)
})

test('an encoded row is written, planned and decoded like the message it stands for', () => {
    const name = 'CSProtoPetInfoSync',
        pets = [
            { guid: '21', config_id: 3, lv: 1 },
            { guid: '22', config_id: 4, lv: 2 },
        ].map(freezeData),
        rows = pets.map((pet) => sharedRow(protocol, name, pet, 'k', () => pet)),
        plain = protocol.encode(rsp(name), { pet_infos: { pets } })
    assert.ok(rows.every((row) => row instanceof EncodedMessage && Object.isFrozen(row)))
    assert.deepEqual(protocol.encode(rsp(name), { pet_infos: { pets: rows } }), plain)
    assert.deepEqual(protocol.encode(rsp(name), { pet_infos: { pets: [rows[0], pets[1]] } }), plain)
    // Any message protobufjs has to write gets the fields back.
    const planned = protocol.encode(rsp(name), { pet_infos: { pets: rows } }, (type, message) =>
        Buffer.from(type.encode(message).finish()),
    )
    assert.deepEqual(planned, plain)
    assert.throws(() => protocol.encode(rsp(name), { pet_infos: { pets: rows, unknown: 1 } }), /Unknown field/)
})

test('a row is encoded again only when it or its other sources changed', () => {
    let built = 0
    const row = freezeData({ guid: '21', lv: 1 }),
        get = (value, key) =>
            sharedRow(protocol, 'CSProtoPetInfoSync', value, key, () => {
                built++
                return value
            })
    const first = get(row, 'a')
    assert.equal(get(row, 'a'), first)
    assert.equal(built, 1)
    assert.notEqual(get(row, 'b'), first)
    assert.equal(built, 2)
    assert.equal(get({ guid: '21', lv: 1 }, 'a'), undefined, 'a row that can still change is never kept')
    assert.equal(
        sharedRow(undefined, 'CSProtoPetInfoSync', row, 'a', () => row),
        undefined,
    )
    // Values protobufjs would have to convert are left to it.
    const odd = freezeData({ guid: '21', lv: '007' })
    assert.equal(get(odd, 'a'), undefined)
})

test('editing pets copies the matching ones only', () => {
    const base = freezeData({
            pets: [
                { guid: '1', pos: 2 },
                { guid: '2', pos: 3 },
                { guid: '3', pos: 2 },
            ],
        }),
        state = { ...base },
        plain = structuredClone(base)
    managePets(state, copyData)
    for (const target of [state, plain])
        editPets(
            target,
            (pet) => pet.pos === 2,
            (pet) => (pet.pos = 0),
        )
    assert.equal(petView(state)[1], base.pets[1])
    assert.deepEqual(
        petView(state).map((pet) => pet.pos),
        [0, 3, 0],
    )
    assert.deepEqual(plain.pets, petView(state))
    assert.equal(base.pets[0].pos, 2)
})

test('attributes and pet lists stay byte for byte the same with reused rows', async (t) => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 }),
        session = { token: '0'.repeat(48) }
    t.after(() => store.close())
    let seq = 1
    for (const name of ['Login', 'EnterGame']) {
        const entry = protocol.byName.get('CSProto' + name)
        await game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: protocol.encode(entry.req, { open_id: 'rows' }),
        })
    }
    const base = store.load(session.id).state,
        ids = tables
            .get('pet')
            .map((row) => row.id)
            .filter((id) => tables.find('template_value', id))
            .slice(0, 12),
        model = { type: 1, lv: 1, feature: 1 }
    base.pets = ids.map((config_id, i) => ({
        ...structuredClone(model),
        guid: String(900 + i),
        config_id,
        hero_id: '0',
    }))
    base.recordPets = []
    let state = freezeData(structuredClone(base.pets))
    const run = (change, reuse) => {
        const next = { ...structuredClone(base), pets: state }
        change?.(next)
        const packets = [],
            push = (name, value) => {
                if (name === 'CSProtoPetInfoSync')
                    value = petSyncPresentation(tables, next, value, reuse ? protocol : undefined)
                packets.push([name, protocol.encode(rsp(name), value)])
            }
        syncBattle({ tables, state: next, now, push, pushBefore: push, protocol: reuse ? protocol : undefined })
        push('CSProtoPetInfoSync', { pet_infos: { pets: next.pets } })
        return packets
    }
    const edited = (index, change) => (next) => {
        next.pets = next.pets.map((pet, i) => (i === index ? freezeData({ ...pet, ...change }) : pet))
    }
    const hero = base.player.heros_info.heros[0].guid
    const changes = [
        undefined,
        undefined,
        edited(3, { lv: 30 }),
        edited(4, { feature: 2 }),
        edited(5, { hero_id: hero }),
        (next) => (next.petHandbookBonuses = { own: { [ids[2]]: { 2001: 55 } }, elements: {} }),
        (next) => (next.petHandbookBonuses = { own: { [ids[2]]: { 2001: 56 } }, elements: {} }),
        undefined,
    ]
    const seen = new Set()
    for (const change of changes) {
        const reused = run(change, true)
        assert.deepEqual(reused, run(change, false), String(change))
        seen.add(reused.map(([, bytes]) => bytes.toString('hex')).join())
    }
    assert.ok(seen.size >= 5, 'the changes really reached the messages')
})
