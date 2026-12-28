import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'

const seed = () => ({
    player: { basic_info: { id: 1 }, heros_info: { heros: [], battle_infos: [] } },
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {} },
})
function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accepted-state-')),
        file = path.join(dir, 'test.sqlite'),
        store = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('accepted', seed)
    store.setOnline(1, true, 'first')
    return { store, file }
}
const fork = (base) => ({ ...base, combat: { ...base.combat, entities: { ...base.combat.entities } } })
const hit = (store, hp) =>
    store.transact(1, 10705, (s) => (s.combat.entities[1] = { ...s.combat.entities[1], hp }), { defer: true, fork })
function saved(file) {
    const other = new Store(file)
    try {
        return other.load(1).state
    } finally {
        other.close()
    }
}

test('telemetry after a flush reuses the accepted state instead of decoding the save', async (t) => {
    const { store, file } = open(t)
    hit(store, 6)
    await store.flushDeferred()
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    hit(store, 5)
    assert.equal(restore.mock.callCount(), 0)
    assert.equal(
        store.read(1, (s) => s.combat.entities[1].hp, { cacheKey: {} }),
        5,
    )
    await store.flushDeferred()
    assert.equal(
        store.read(1, (s) => s.combat.entities[1].hp, { cacheKey: {} }),
        5,
    )
    assert.equal(restore.mock.callCount(), 0)
    restore.mock.restore()
    assert.equal(saved(file).combat.entities[1].hp, 5)
    assert.deepEqual(store.load(1).state.combat.entities, saved(file).combat.entities)
})

test('a durable commit, reconnect or failed callback never exposes a stale accepted state', async (t) => {
    const { store } = open(t),
        hp = () => store.read(1, (s) => s.combat.entities[1].hp, { cacheKey: {} })
    hit(store, 6)
    await store.flushDeferred()
    store.transact(1, 1, (s) => (s.combat.entities[1].hp = 3))
    assert.equal(hp(), 3)
    store.transact(1, 10705, (s) => assert.equal(s.combat.entities[1].hp, 3), { defer: true, fork })
    await store.flushDeferred()
    assert.throws(
        () =>
            store.transact(
                1,
                10705,
                (s) => {
                    s.combat.entities[1] = { hp: 0 }
                    throw Error('rejected')
                },
                { defer: true, fork },
            ),
        /rejected/,
    )
    assert.equal(hp(), 3)
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    store.setOnline(1, false)
    store.setOnline(1, true, 'second')
    hit(store, 2)
    assert(restore.mock.callCount() > 0)
    assert.equal(hp(), 2)
})

test('a synchronous durable edge publishes the same state as its row', async (t) => {
    const { store, file } = open(t)
    store.transact(1, 10705, (s) => (s.combat.entities[1] = { hp: 0 }), { defer: true, fork, persistWhen: () => true })
    assert.equal(store.pending.size, 0)
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    store.transact(1, 10705, (s) => assert.equal(s.combat.entities[1].hp, 0), { defer: true, fork })
    assert.equal(restore.mock.callCount(), 0)
    restore.mock.restore()
    assert.equal(saved(file).combat.entities[1].hp, 0)
})
