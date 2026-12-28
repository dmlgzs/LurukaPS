import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CombatLayout } from '../src/combat-layout.js'
import { effectRecord, forkCombatJournal, savedEffects, writeEffect } from '../src/damage-journal.js'
import { Store } from '../src/store.js'

const effectId = (i) => String(72521454800863000n + BigInt(i))
const effect = (i, extra) => ({ op: 1, uniqueId: effectId(i), tar_id: '9', buff: { cfg_id: 5, layer: 1 }, ...extra })
const activation = (i) => ({ scopeKey: 'runtime:4:' + i, packIds: [i], active: true, generation: i })
const byId = (count, make, id = String) => Object.fromEntries(Array.from({ length: count }, (_, i) => [id(i), make(i)]))
const seed = () => ({
    player: { basic_info: { id: 1 }, heros_info: { heros: [], battle_infos: [] } },
    pets: [],
    ornaments: [],
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    home: { stage: 1 },
    retiredTrialActors: ['11', '12'],
    petHandbookCastReceipts: ['a', 'b', 'c'],
    combat: {
        map_id: 100,
        runtimeEpoch: 4,
        report_count: 0,
        entities: { 1: { hp: 7 } },
        bullets: {},
        elements: byId(100, effect, effectId),
        enemyActivations: byId(40, activation),
        enemyTerminals: { 3: { generation: 3, hp: 0 } },
    },
})
function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'save-unchanged-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 })
    Store.verifyAccepted = true
    t.after(async () => {
        Store.verifyAccepted = false
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('unchanged', seed)
    store.setOnline(1, true, 'first')
    return store
}
const fork = (base) => ({ ...base, combat: forkCombatJournal(base.combat, false, true) })
// One battle report and its background save. Returns the written row names.
async function report(t, store, change = () => {}) {
    const pack = CombatLayout.prototype.pack,
        written = []
    const spy = t.mock.method(CombatLayout.prototype, 'pack', function (...args) {
        const snap = pack.apply(this, args)
        written.push(...snap.changes.rows.map(([kind, key, ordinal]) => `${kind}/${key}${ordinal < 0 ? ' gone' : ''}`))
        return snap
    })
    let live
    store.transact(
        1,
        1,
        (state) => {
            state.combat.report_count++
            change(state)
            live = state
        },
        { defer: true, fork },
    )
    await store.flushDeferred()
    spy.mock.restore()
    // What a new process would read must be exactly what this one holds.
    assert.deepEqual(store.load(1).state.combat, structuredClone({ ...live.combat }))
    return written.filter((row) => row !== 'checkpoint/report_count')
}

test('only changed combat history is written, and edits after a save are never missed', async (t) => {
    const store = open(t)
    await report(t, store)
    assert.deepEqual(await report(t, store), [])
    assert.deepEqual(await report(t, store), [])

    const changed = await report(t, store, ({ combat }) => {
        combat.enemyActivations = { ...combat.enemyActivations, 7: { ...combat.enemyActivations[7], active: false } }
        writeEffect(combat, effectId(30), effect(30, { op: 3 }), {})
    })
    assert.equal(changed.length, 2)
    assert(changed.includes('enemyActivations/7'))
    assert(changed.some((row) => row.startsWith('effectBlock/')))

    // An equal copy of the dictionary is not a change; a removed row is.
    assert.deepEqual(
        await report(t, store, ({ combat }) => (combat.enemyActivations = structuredClone(combat.enemyActivations))),
        [],
    )
    assert.deepEqual(
        await report(t, store, ({ combat }) => {
            const { 39: _, ...rest } = combat.enemyActivations
            combat.enemyActivations = rest
        }),
        ['enemyActivations/39 gone'],
    )
    assert.deepEqual(await report(t, store), [])
})

test('a failed save cannot make a later one skip its rows', async (t) => {
    const store = open(t)
    await report(t, store)
    const change = ({ combat }) => {
        combat.enemyActivations = { ...combat.enemyActivations, 40: activation(40) }
    }
    store.transact(1, 1, change, { defer: true, fork })
    // Pack the pending rows without ever committing them.
    store.db.exec("CREATE TRIGGER disk_full BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    assert.throws(() => store.flushPending(), /disk full/)
    store.db.exec('DROP TRIGGER disk_full')
    await store.flushDeferred()
    assert.deepEqual(store.load(1).state.combat.enemyActivations[40], activation(40))
    assert.equal(Object.keys(store.load(1).state.combat.enemyActivations).length, 41)
})

test('stored lists are lent back as lists and stay replaceable', async (t) => {
    const store = open(t)
    await report(t, store)
    const read = () => store.read(1, (state) => state, { cacheKey: store })
    const lists = () => [read().retiredTrialActors, read().petHandbookCastReceipts]
    assert.deepEqual(lists(), [
        ['11', '12'],
        ['a', 'b', 'c'],
    ])
    assert(lists().every((list) => Array.isArray(list) && Object.isFrozen(list)))
    await report(t, store, (state) => (state.petHandbookCastReceipts = [...state.petHandbookCastReceipts, 'd']))
    assert.deepEqual(lists()[1], ['a', 'b', 'c', 'd'])
    await report(t, store, (state) => (state.petHandbookCastReceipts = ['d']))
    assert.deepEqual(lists()[1], ['d'])
    assert.deepEqual(store.load(1).state.petHandbookCastReceipts, ['d'])
})

test('reading effects for a save leaves the live blocks in place', () => {
    const battle = forkCombatJournal(seed().combat, false, true),
        before = Object.getOwnPropertyDescriptor(battle, 'elements').get
    assert(before)
    const saved = savedEffects(battle)
    assert.deepEqual(saved, byId(100, effect, effectId))
    writeEffect(battle, effectId(100), effect(100), {})
    assert.equal(saved[effectId(100)], undefined)
    assert.deepEqual(effectRecord(battle, effectId(100)), effect(100))
    assert.deepEqual(Object.keys(battle.elements), Object.keys(byId(101, effect, effectId)))
    assert.equal(savedEffects({ elements: saved }), saved)
})
