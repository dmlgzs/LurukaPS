import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

test('current empty boxes can be named and swaps publish positions before ACK with atomic persistence', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-box-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = Buffer.from('伙伴之家').toString('base64'),
        account = 'pet-box-current',
        max = Number(tables.get('game').find((row) => row.title === 'PET_BOX_NUM').value)
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, {
                clock: () => 1800000000,
                rng: () => 0,
                starterProfile: 'normal',
            })
        },
        call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        disk = () => savedRow(store, session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        build()
        call('EnterGame', { open_id: account })
        assert.equal(state().pets.length, 0)
        assert(!state().petBoxes.some((row) => row.id === max))
        const beforeName = state(),
            savedName = disk(),
            encode = protocol.encode,
            boxSync = protocol.byName.get('CSProtoPetBoxInfoSync')
        protocol.encode = function (type, data) {
            if (type === boxSync.rsp) throw Error('pet-box-name-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('PetBoxRename', { box_id: max, box_name: name }), /pet-box-name-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), beforeName)
        assert.deepEqual(disk(), savedName)
        const named = call('PetBoxRename', { box_id: max, box_name: name }),
            nameSyncIndex = named.findIndex((p) => p.id === boxSync.id),
            nameAck = named.findIndex((p) => p.id === 6546)
        assert(nameSyncIndex >= 0 && nameSyncIndex < nameAck)
        assert.equal(decode(named[nameSyncIndex]).box_infos.find((row) => row.id === max).box_name, name)
        assert.equal(state().pets.length, 0, 'naming an empty box does not grant a pet')
        const afterName = state()
        assert.throws(() => call('PetBoxRename', { box_id: max + 1, box_name: name }), {
            code: ErrorCode.PetBoxNotExist,
        })
        // Current 10568 is a hub prompt, 10563 is the missing house.
        assert.throws(() => call('PetBoxRename', { box_id: 0, box_name: name }), { code: ErrorCode.PetBoxNotExist })
        assert.deepEqual(state(), afterName)
        const granted = call('GMCommand', {
            command: Buffer.from('give').toString('base64'),
            args: [5, 500126, 3].map((v) => Buffer.from(String(v)).toString('base64')),
        })
        assert(!granted.some((p) => p.id === boxSync.id))
        assert.equal(state().petBoxes.find((row) => row.id === 1).box_name, '')
        const otherName = Buffer.from('奇波小屋1').toString('base64')
        const renamed = call('PetBoxRename', { box_id: 1, box_name: otherName })
        assert.deepEqual(decode(renamed.find((p) => p.id === boxSync.id)).box_infos, [{ id: 1, box_name: otherName }])
        assert(!call('PetBoxRename', { box_id: 1, box_name: otherName }).some((p) => p.id === boxSync.id))
        const [a, b] = state().pets,
            positions = new Map([
                [a.guid, a.box_id],
                [b.guid, b.box_id],
            ]),
            request = { guid: a.guid, target_guid: b.guid },
            beforeSwap = state(),
            savedSwap = disk(),
            petSync = protocol.byName.get('CSProtoPetInfoSync')
        protocol.encode = function (type, data) {
            if (type === petSync.rsp) throw Error('pet-box-swap-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('ExchangePetBoxId', request), /pet-box-swap-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), beforeSwap)
        assert.deepEqual(disk(), savedSwap)
        const packets = call('ExchangePetBoxId', request),
            cache = new Map(positions)
        assert.deepEqual(
            packets.filter((p) => [6517, 6547, 10006, 10009].includes(p.id)).map((p) => p.id),
            [6517],
        )
        assert.deepEqual(
            decode(packets.find((p) => p.id === 6517)).pet_infos.pets.map((p) => p.guid),
            [a.guid, b.guid],
        )
        let atCallback
        for (const packet of packets) {
            if (packet.id === petSync.id)
                for (const pet of decode(packet).pet_infos.pets) cache.set(pet.guid, pet.box_id)
            if (packet.id === 6543) atCallback = new Map(cache)
        }
        assert.equal(atCallback.get(a.guid), positions.get(b.guid))
        assert.equal(atCallback.get(b.guid), positions.get(a.guid))
        assert.deepEqual(state().player.group_mgrs, beforeSwap.player.group_mgrs)
        assert.deepEqual(state().world, beforeSwap.world)
        assert.equal(state().pets.length, beforeSwap.pets.length)
        const revision = state().petRevision
        call('ExchangePetBoxId', { guid: a.guid, target_guid: a.guid })
        assert.equal(state().petRevision, revision, 'same pet is an idempotent no-op, not a second swap')
        const finalPets = structuredClone(state().pets)
        store.close()
        store = null
        session = {}
        build()
        const fresh = call('EnterGame', { open_id: account })
        const names = decode(fresh.find((p) => p.id === boxSync.id)).box_infos
        assert.deepEqual(
            names.map((row) => row.id).sort((a, b) => a - b),
            [1, max],
        )
        assert.equal(names.find((row) => row.id === 1).box_name, otherName)
        assert.equal(state().petBoxes.find((row) => row.id === max).box_name, name)
        assert.deepEqual(state().pets, finalPets)
        assert.equal(JSON.parse(disk().state).petBoxes.find((row) => row.id === max).box_name, name)
    } finally {
        store?.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
