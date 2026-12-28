import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'

test('a read-only query answers from the committed state an online player already has', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'online-read-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const seed = (id) => () => ({
        player: { basic_info: { id }, heros_info: { heros: [], battle_infos: [] } },
        world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
        combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {} },
    })
    store.login('online', seed(1))
    store.login('offline', seed(2))
    store.setOnline(1, true, 'first')
    const fork = (base) => ({ ...base, combat: { ...base.combat, entities: { ...base.combat.entities } } }),
        hp = (id = 1) => store.read(id, (state) => state.combat.entities[1].hp)
    store.transact(1, 10705, (state) => (state.combat.entities[1] = { hp: 6 }), { defer: true, fork })
    assert.equal(hp(), 6, 'a change that still waits for its save')
    await store.flushDeferred()

    const restore = t.mock.method(CombatLayout.prototype, 'restore'),
        decoded = () => {
            const count = restore.mock.callCount()
            restore.mock.resetCalls()
            return count
        }
    assert.deepEqual([hp(), hp()], [6, 6])
    assert.equal(decoded(), 0)
    assert.equal(hp(2), 7, 'nobody is connected for the other account')
    assert.equal(decoded(), 1)
    // Any later version replaces it.
    store.transact(1, 1, (state) => (state.combat.entities[1].hp = 3))
    assert.equal(hp(), 3)
    store.transact(1, 10705, (state) => (state.combat.entities[1] = { hp: 2 }), { defer: true, fork })
    assert.equal(hp(), 2)
    await store.flushDeferred()
    decoded()
    store.setOnline(1, false)
    assert.equal(hp(), 2)
    assert.equal(decoded(), 1, 'the state belongs to the connection')
})
