import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { createPets } from '../src/pets.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { hasPetDraft } from '../src/roster-draft.js'
import { Store } from '../src/store.js'

test('looking up one pet copies none, and changing one copies only that pet', async (t) => {
    const config = configuration(),
        protocol = new Protocol(config.base),
        tables = new Tables(config.tables),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-lookup-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, { clock: () => 1797359061 }),
        session = { token: '0'.repeat(48) }
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    let seq = 1
    const call = (name, value = {}) => {
        const entry = protocol.byName.get('CSProto' + name),
            payload = entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload }, () => true)
    }
    await call('Login', { open_id: 'pets' })
    store.setOnline(session.id, true, session.token)
    await call('EnterGame', { open_id: 'pets' })
    store.transact(session.id, 0, (state) => createPets(tables, state, 500001, 4))
    // The first request after a plain edit works on a decoded save.
    await call('GamePause', { operate: true, game_time: '1' })
    const pets = () => store.read(session.id, (state) => [...state.pets]),
        // Whether the list was still the published one when the handler returned.
        borrowed = {}
    for (const name of ['SwitchPetAction', 'PetLock']) {
        const { id } = protocol.byName.get('CSProto' + name),
            handler = game.handlers.get(id)
        game.handlers.set(id, (c, r) => {
            const response = handler(c, r)
            borrowed[name] = hasPetDraft(c.state)
            return response
        })
    }
    const before = pets(),
        { guid, is_lock } = before[1]
    assert(before.length >= 4 && before.every(Object.isFrozen))

    await call('SwitchPetAction', { uuid: guid, type: 2 })
    assert.equal(store.load(session.id).state.combat.petPresentation[guid].type, 2)
    await call('PetLock', { guid, lock_operate: !is_lock })
    assert.deepEqual(borrowed, { SwitchPetAction: true, PetLock: true })
    const after = pets()
    assert.equal(!!after[1].is_lock, !is_lock)
    assert.deepEqual(
        after.map((pet, index) => pet === before[index]),
        before.map((_, index) => index !== 1),
    )
    await assert.rejects(async () => call('SwitchPetAction', { uuid: '1', type: 1 }), /Pet not owned/)
})
