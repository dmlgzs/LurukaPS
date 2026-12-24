import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CombatLayout } from '../src/combat-layout.js'
import { trackedRows } from '../src/dirty-rows.js'
import { equalData, copyData } from '../src/plain-data.js'
import { SharedDraft } from '../src/shared-draft.js'
import { Store } from '../src/store.js'

const seed = () => ({
    player: {
        basic_info: { id: 1 },
        heros_info: { heros: [{ guid: '1', conf_id: 1, pet_id: '9' }], battle_infos: [] },
        sbag_infos: { items: [{ guid: '5', itemid: 7, itemnum: 1, itemtype: 3 }] },
        soulessence_infos: { soulessences: [] },
    },
    pets: [{ guid: '9', config_id: 3, hero_id: '1' }],
    ornaments: [],
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    home: { stage: 1, builds: [{ guid: 1, build_id: 2 }], technology: { levels: { 4: { level: 1 } } } },
    achievements: { entries: { 8: { value: 1, finishTime: 0, claimed: false } }, lastAwardPoint: 0 },
    combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {} },
})
function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accepted-adopt-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 })
    Store.verifyAccepted = true
    t.after(async () => {
        Store.verifyAccepted = false
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('adopt', seed)
    store.setOnline(1, true, 'first')
    return store
}
const request = (store, fn, options = {}) =>
    store.transact(1, 1, fn, { local: true, managedRows: true, asyncCommit: true, commitOwner: () => true, ...options })

test('consecutive requests continue from the committed state without decoding it again', async (t) => {
    const store = open(t)
    await request(store, (s) => void (s.home.stage = 2))
    // Every reuse below is also compared field by field with a real decode.
    Store.verifyAccepted = false
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    await request(store, (s) => {
        assert.equal(s.home.stage, 2)
        assert.deepEqual(s.home.builds, [{ guid: 1, build_id: 2 }])
        s.player.sbag_infos.items[0].itemnum = 4
    })
    assert.equal(restore.mock.callCount(), 0)
    restore.mock.restore()
    Store.verifyAccepted = true
    for (let i = 0; i < 4; i++)
        await request(store, (s) => {
            assert.equal(s.player.sbag_infos.items[0].itemnum, 4 + i)
            assert.equal(s.player.heros_info.heros[0].pet_id, '9')
            assert.equal(s.home.technology.levels[4].level, 1 + i)
            s.player.sbag_infos.items[0].itemnum++
            s.home.technology.levels[4].level++
        })
    assert.equal(store.load(1).state.player.sbag_infos.items[0].itemnum, 8)
})

test('a reused state lends the published collections, not the request copies', async (t) => {
    const store = open(t)
    let leaked
    await request(store, (s) => {
        leaked = s.player.sbag_infos.items
        leaked[0].itemnum = 2
    })
    const items = () =>
        store.transact(1, 10705, (s, _, base) => base.player.sbag_infos, { defer: true, fork: (b) => ({ ...b }) })
    const bag = items()
    assert(Object.isFrozen(bag) && Object.isFrozen(bag.items) && trackedRows(bag.items))
    // A handler that kept its own reference cannot change the accepted state.
    leaked[0].itemnum = 99
    assert.equal(items().items[0].itemnum, 2)
})

test('failed requests and removed rows never reach the reused state', async (t) => {
    const store = open(t)
    await request(store, (s) => void (s.home.stage = 2))
    await assert.rejects(async () =>
        request(store, (s) => {
            s.home.stage = 9
            s.pets.pop()
            throw Error('rejected')
        }),
    )
    await request(store, (s) => {
        assert.equal(s.home.stage, 2)
        assert.equal(s.pets.length, 1)
        s.player.heros_info.heros[0].pet_id = '0'
        s.pets.pop()
        delete s.achievements.entries[8]
    })
    await request(store, (s) => {
        assert.deepEqual([s.pets.length, Object.keys(s.achievements.entries).length], [0, 0])
        assert.equal(s.player.heros_info.heros[0].pet_id, '0')
        s.home.stage = 3
    })
    assert.equal(store.load(1).state.home.stage, 3)
})

test('sharing a nested value copies only its own path', () => {
    const lazy = { value: { deep: 1 } },
        source = { a: { rows: [1], other: lazy }, b: {} }
    Object.defineProperty(source.b, 'later', { get: () => assert.fail('opened'), enumerable: true, configurable: true })
    const draft = new SharedDraft(source),
        rows = Object.freeze([1])
    draft.share(['a', 'rows'], rows)
    draft.share(['b', 'later'], {})
    draft.share(['a', 'missing'], {})
    draft.share(['a', 'other'], [])
    assert.equal(draft.state.a.rows, rows)
    assert.equal(draft.state.a.other, lazy)
    assert.equal(draft.state.b, source.b)
    assert.notEqual(source.a.rows, rows)
    assert(!Object.hasOwn(draft.state.a, 'missing'))
})

test('ordinary comparison agrees with the platform comparison', () => {
    const tag = Symbol('column'),
        sparse = [1, , 3],
        named = Object.assign([1], { extra: 1 }),
        values = [
            0,
            -0,
            NaN,
            null,
            undefined,
            '',
            '0',
            {},
            [],
            [1],
            [undefined],
            [,],
            sparse,
            named,
            { a: 1 },
            { a: undefined },
            { b: undefined },
            { a: 1, b: [{ c: 2 }] },
            { b: [{ c: 2 }], a: 1 },
            { a: 1, [tag]: 1 },
            { a: 1, [tag]: 2 },
            Object.assign(Object.create(null), { a: 1 }),
            new Date(1),
            new Date(2),
            new Map([[1, 1]]),
            new Map([[1, 2]]),
            new Uint8Array([1]),
        ]
    for (const a of values)
        for (const b of [...values, copyData(a instanceof Object && !Array.isArray(a) ? { ...a } : a)])
            assert.equal(equalData(a, b), isDeepStrictEqual(a, b))
    assert.equal(equalData({ x: values[19] }, { x: values[20] }), false)
})
