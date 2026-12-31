import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { Store } from '../src/store.js'
import { ErrorCode } from '../src/error-codes.js'

test('current pet box unlock accepts the omitted uint default, preserves explicit operations and survives atomic failure and cold login', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'current-box-unlock-')),
        filename = path.join(directory, 'private.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        entry = protocol.byName.get('CSProtoPetBoxLock'),
        sync = protocol.byName.get('CSProtoPetInfoSync'),
        count = Number(tables.get('game').find((row) => row.title === 'PET_BOX_NUM').value)
    assert(count > 1)
    let store, game, session, sequence
    const open = () => {
        store = new Store(filename)
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
        session = {}
        sequence = 1
    }
    const call = (name, request = {}) => {
        const route = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: route.id,
            seq: sequence++,
            payload: protocol.encode(route.req, request),
        })
    }
    const login = () => call('EnterGame', { open_id: 'pet-box-unlock-default-current' })
    const state = () => store.load(session.id).state
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
    })
    const lockPacket = (packets) => protocol.decode(sync.rsp, packets.find((packet) => packet.id === sync.id).payload)
    try {
        open()
        login()
        const assets = { pets: structuredClone(state().pets), groups: structuredClone(state().player.group_mgrs) }
        const locked = call('PetBoxLock', { box_id: 1, lock_operate: 1 })
        assert.deepEqual(lockPacket(locked).lock_box_id, [1])
        for (const frame of [locked.find((p) => p.id === sync.id), game.packet(sync.id, { lock_box_id: [1] })]) {
            const update = protocol.decode(sync.rsp, frame.payload)
            assert.deepEqual(update.pet_infos.pets, [])
            assert.deepEqual(update.pet_infos.fight_info, [])
            assert.deepEqual(update.pet_infos.guid, [])
            assert.deepEqual(update.lock_box_id, [1])
        }
        assert(locked.findIndex((p) => p.id === sync.id) < locked.findIndex((p) => p.id === entry.id))
        // Current petAction.req_lockPetBox removes an unlocked house locally
        // in the successful reply callback; an empty list push is optional.
        assert(call('PetBoxLock', { box_id: 1, lock_operate: 0 }).some((p) => p.id === entry.id))
        assert.deepEqual(state().lockedPetBoxes, [])
        const relocked = call('PetBoxLock', { box_id: 1, lock_operate: 1 })
        assert.deepEqual(
            lockPacket(relocked).lock_box_id,
            [1],
            'relocking after an empty list must not reuse the old sent cache',
        )
        assert(relocked.findIndex((p) => p.id === sync.id) < relocked.findIndex((p) => p.id === entry.id))
        const omitted = protocol.decode(entry.req, protocol.encode(entry.req, { box_id: 1 }))
        assert.equal(Object.hasOwn(omitted, 'lock_operate'), false, 'exercise absence, not an explicit encoded zero')
        const unlocked = call('PetBoxLock', omitted)
        assert(unlocked.some((p) => p.id === entry.id))
        assert.deepEqual(state().lockedPetBoxes, [])
        assert.deepEqual(state().pets, assets.pets)
        assert.deepEqual(state().player.group_mgrs, assets.groups)

        call('PetBoxLock', { box_id: 1, lock_operate: 1 })
        const beforeFailure = snapshot(),
            cacheBeforeFailure = structuredClone(session.syncCache),
            encode = protocol.encode.bind(protocol)
        protocol.encode = (name, value) => {
            if (name === sync.rsp) throw Error('box-unlock-sync-codec')
            return encode(name, value)
        }
        assert.throws(() => call('PetBoxLock', { box_id: 1 }), /box-unlock-sync-codec/)
        assert.deepEqual(snapshot(), beforeFailure, 'failed unlock cannot lose the saved lock or pending changes')
        assert.deepEqual(session.syncCache, cacheBeforeFailure, 'failed dispatch cannot invalidate the sent cache')
        protocol.encode = encode
        assert(call('PetBoxLock', { box_id: 1, lock_operate: 0 }).some((p) => p.id === entry.id))
        assert.deepEqual(state().lockedPetBoxes, [])
        const beforeInvalid = snapshot()
        assert.throws(
            () => call('PetBoxLock', { box_id: 1, lock_operate: 2 }),
            (e) => e.code === ErrorCode.PetLockOperate,
        )
        assert.throws(
            () => call('PetBoxLock'),
            (e) => e.code === ErrorCode.PetBoxNotExist,
        )
        assert.deepEqual(snapshot(), beforeInvalid)
        call('PetBoxLock', { box_id: 1, lock_operate: 1 })
        call('PetBoxLock', { box_id: 1 })
        store.close()
        store = undefined
        open()
        assert.deepEqual(lockPacket(login()).lock_box_id, [])
        assert.deepEqual(state().lockedPetBoxes, [])
        assert.deepEqual(state().pets, assets.pets)
        assert.deepEqual(state().player.group_mgrs, assets.groups)
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('current-box-unlock-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
