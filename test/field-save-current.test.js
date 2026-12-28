import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CombatLayout } from '../src/combat-layout.js'
import { forkCombatJournal, sameHistory, writeEffect } from '../src/damage-journal.js'
import { changedFields, queryDraft } from '../src/query-draft.js'
import { Store } from '../src/store.js'

const seed = () => ({
    player: {
        basic_info: { id: 1, lv: 5, gold: 50, title: 'kept' },
        attr_infos: { attrs: [{ attr_id: 2, attr_val: '50' }] },
        sbag_infos: { items: [{ guid: '71', itemid: 5, itemnum: 9, itemtype: 3 }] },
        heros_info: { heros: [], battle_infos: [{ hero_id: '11', hp: 90 }] },
    },
    pets: [
        { guid: '21', config_id: 3, lv: 1 },
        { guid: '22', config_id: 4, lv: 2 },
    ],
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 }, angle: 7, area_id: 4, pause: { operate: false } },
    combat: {
        map_id: 100,
        runtimeEpoch: 4,
        entities: { 1: { hp: 7 }, 2: { hp: 8 } },
        bullets: {},
        petSp: { 5: 1 },
        heroCooldowns: { version: 1, actors: { 11: { 3: { cd_time_p: '9' } } } },
        report_count: 1,
    },
    tasks: [{ task_id: 6, nodes: [] }],
    taskRecords: [{ task_id: 5, count: 1 }],
    itemAcquisitionCounts: { '3:1': 2 },
    journey: { traceId: 0, targets: { 1: { value: 1 } } },
    clock: { at: 1 },
    flag: 1,
})
const all = () => true
const draft = (state) => queryDraft(state, true, true)

test('changed fields are listed by name in key order', () => {
    const list = (change, base = seed()) => {
        const { state, touched } = draft(base)
        change(state)
        return touched(all)?.map((path) => path.join('.'))
    }
    assert.deepEqual(
        list(() => {}),
        [],
    )
    // Opening or rewriting a field with equal content is no change.
    assert.deepEqual(
        list((s) => {
            s.combat.entities[1].hp = 7
            s.clock = { at: 1 }
        }),
        [],
    )
    assert.deepEqual(
        list((s) => {
            s.flag = 2
            s.combat.entities[1].hp = 1
            s.world.pause = { operate: true }
            delete s.clock
            s.added = 1
            s.combat.also = 2
        }),
        ['world.pause', 'combat.entities', 'combat.also', 'clock', 'flag', 'added'],
    )
    // A field at another position, or one without a value, needs a full save.
    assert.equal(
        list((s) => {
            delete s.clock
            s.clock = { at: 1 }
        }),
        undefined,
    )
    assert.equal(
        list((s) => void (s.flag = undefined)),
        undefined,
    )
    const { state, touched } = draft(seed())
    state.flag = 2
    assert.equal(
        touched((name) => name !== 'flag'),
        undefined,
    )
})

test('two published states are compared the same way without loading anything', () => {
    const before = seed(),
        names = (after) => changedFields(before, after, all)?.map((path) => path.join('.'))
    assert.deepEqual(names({ ...before }), [])
    assert.deepEqual(names({ ...before, clock: { at: 1 }, world: { ...before.world, pos: { x: 9, y: 2, z: 3 } } }), [
        'world.pos',
    ])
    const { clock, ...rest } = before
    assert.deepEqual(names({ ...rest, more: 1 }), ['clock', 'more'])
    assert.equal(names({ ...rest, clock }), undefined, 'the field moved')
    const lazy = (get) => Object.defineProperty({ ...before }, 'flag', { get, enumerable: true, configurable: true })
    const never = () => assert.fail('loaded')
    const loading = lazy(never)
    assert.deepEqual(
        changedFields(loading, Object.defineProperties({}, Object.getOwnPropertyDescriptors(loading)), all),
        [],
    )
    assert.equal(
        changedFields(
            loading,
            lazy(() => assert.fail('loaded')),
            all,
        ),
        undefined,
    )
})

function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'field-save-')),
        file = path.join(dir, 'test.sqlite'),
        store = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('field', seed)
    store.setOnline(1, true, 'first')
    // Every save made this way is compared with a full save of the same state.
    CombatLayout.verifyCarried = Store.verifyAccepted = true
    t.after(() => (CombatLayout.verifyCarried = Store.verifyAccepted = false))
    let short = 0
    const pack = CombatLayout.prototype.packFields
    t.mock.method(CombatLayout.prototype, 'packFields', function (...args) {
        const snap = pack.apply(this, args)
        if (snap) short++
        return snap
    })
    const request = (change) => store.transact(1, 1, change, { managedRows: true, local: true })
    request((s) => void s.report)
    return {
        store,
        request,
        // How many saves took the short path.
        taken: () => short,
        // Whether saving this change took the short path.
        short(change) {
            const before = short
            request(change)
            return short > before
        },
        reopened() {
            const other = new Store(file)
            try {
                return other.load(1).state
            } finally {
                other.close()
            }
        },
    }
}

test('a few changed fields are saved without the rest and read back the same', (t) => {
    const { store, request, short, reopened } = open(t)
    request((s) => void (s.flag = 0))
    const expected = structuredClone(store.load(1).state)
    const changes = [
        (s) => void (s.flag = 2),
        (s) => void (s.clock = { at: 5, note: '",\\"__v5Rows\\":1}' }),
        (s) => void (s.world.pause = { operate: true }),
        (s) => void Object.assign(s.world, { pos: { x: 4, y: 5, z: 6 }, angle: 8 }),
        (s) => void s.combat.report_count++,
        (s) => void (s.combat.entities[1].hp = 3),
        (s) => void delete s.combat.entities[2],
        (s) => void (s.combat.entities[9] = { hp: 1 }),
        (s) => void (s.combat.petSp[5] = 4),
        (s) => void (s.combat.heroCooldowns = { ...s.combat.heroCooldowns, paused_at_ms: 9 }),
        (s) => void (s.combat.heroCooldowns.actors[11][3].cd_time_p = '12'),
        (s) => void delete s.combat.heroCooldowns.paused_at_ms,
        (s) => void (s.player.heros_info = { ...s.player.heros_info, battle_infos: [{ hero_id: '11', hp: 5 }] }),
        (s) => void s.tasks.push({ task_id: 7, nodes: [{ node_id: 1 }] }),
        (s) => void s.tasks.shift(),
        (s) => void s.taskRecords.push({ task_id: 6, count: 1 }),
        (s) => void (s.itemAcquisitionCounts['3:2'] = 5),
        (s) => void (s.journey.targets[2] = { value: 3 }),
        (s) => void (s.journey.traceId = 4),
        (s) => void (s.nextItemGuid = '77'),
        (s) => void (s.player.basic_info.lv = 6),
        (s) => {
            s.player.basic_info.gold = 70
            s.player.attr_infos.attrs[0].attr_val = '70'
        },
        (s) => void s.player.attr_infos.attrs.push({ attr_id: 700, attr_val: '3' }),
        (s) => void (s.player.sbag_infos.items[0].itemnum = 4),
        (s) => void s.player.sbag_infos.items.push({ guid: '78', itemid: 6, itemnum: 1, itemtype: 3 }),
        (s) => void s.player.sbag_infos.items.shift(),
        (s) => void (s.pets[1].lv = 9),
        (s) => void (s.first = { a: 1 }),
        (s) => void (s.second = 2),
        (s) => void delete s.first,
        (s) => void (s.first = { b: 1 }),
        (s) => void (s.combat.fresh = [1]),
        (s) => void delete s.combat.fresh,
    ]
    const taken = changes.map((change) => {
        change(expected)
        return short(change)
    })
    assert.ok(taken.filter(Boolean).length >= 30, taken.join())
    assert.deepEqual(store.load(1).state, expected)
    const order = Object.keys(reopened())
    assert.ok(order.indexOf('second') < order.indexOf('first'), 'a field added again comes last')
    assert.deepEqual(reopened(), expected)
    // Anything it does not know is still saved in full.
    for (const change of [
        (s) => void (s.player.settings = { quality: 1 }),
        (s) => void (s.world.weather = 2),
        (s) => void (s.combat.runtimeEpoch = 5),
    ]) {
        change(expected)
        assert.equal(short(change), false, String(change))
    }
    assert.deepEqual(reopened(), expected)
})

test('unsaved moves and hits are part of the next save', async (t) => {
    const { store, request, short, reopened } = open(t)
    request((s) => void (s.flag = 0))
    const fork = (base) => ({
            ...base,
            world: { ...base.world, pos: { ...base.world.pos } },
            combat: { ...base.combat, entities: { ...base.combat.entities } },
        }),
        defer = (change) => store.transact(1, 10705, change, { defer: true, fork })
    defer((s) => void (s.world.pos.x = 40))
    defer((s) => void (s.combat.entities[1] = { hp: 2 }))
    assert.ok(short((s) => void (s.flag = 9)))
    let state = reopened()
    assert.deepEqual([state.world.pos.x, state.combat.entities[1].hp, state.flag], [40, 2, 9])
    // The state kept for the next request is the saved one.
    defer((s) => void s.combat.report_count++)
    await store.flushDeferred()
    state = reopened()
    assert.deepEqual([state.world.pos.x, state.combat.entities[1].hp, state.combat.report_count], [40, 2, 2])
    assert.deepEqual(store.load(1).state, state)
})

test('a refused save leaves the last state for the next request', (t) => {
    const { store, request, short, reopened } = open(t)
    request((s) => void (s.flag = 3))
    store.db.exec(`CREATE TEMP TRIGGER refuse BEFORE UPDATE OF revision ON main.players
        BEGIN SELECT RAISE(ABORT,'refused'); END`)
    assert.throws(
        () =>
            request((s) => {
                s.flag = 4
                s.tasks.push({ task_id: 8, nodes: [] })
                s.combat.entities[1].hp = 1
            }),
        /refused/,
    )
    store.db.exec('DROP TRIGGER refuse')
    assert.ok(short((s) => void assert.deepEqual([s.flag++, s.tasks.length, s.combat.entities[1].hp], [3, 1, 7])))
    const state = reopened()
    assert.deepEqual([state.flag, state.tasks.length, state.combat.entities[1].hp], [4, 1, 7])
})

test('a new connection starts with a full save', (t) => {
    const { store, short } = open(t)
    const step = (s) => void s.flag++
    assert.ok(short(step))
    store.setOnline(1, false)
    store.setOnline(1, true, 'second')
    assert.equal(short(step), false)
    assert.ok(short(step))
})

test('timed saves store only what reports changed, also while newer ones arrive', async (t) => {
    const { store, request, reopened, ...saves } = open(t)
    request((s) => void (s.flag = 0))
    const first = saves.taken(),
        taken = () => saves.taken() - first
    const fork = (base) => ({ ...base, combat: { ...base.combat, entities: { ...base.combat.entities } } }),
        report = (change) => store.transact(1, 10705, change, { defer: true, fork }),
        hit = (hp) => report((s) => void (s.combat.entities[1] = { hp }))
    hit(6)
    await store.flushDeferred()
    assert.equal(taken(), 1)
    // The rows of an untouched entity are reused, a removed and a new one saved.
    report((s) => {
        delete s.combat.entities[1]
        s.combat.entities[3] = { hp: 30 }
        s.combat.report_count++
    })
    await store.flushDeferred()
    assert.equal(taken(), 2)
    assert.deepEqual(reopened().combat.entities, { 2: { hp: 8 }, 3: { hp: 30 } })
    for (let i = 0; i < 4; i++) {
        hit(100 + i)
        const saving = store.flushDeferred()
        // This one is not part of the save that has just started.
        report((s) => void (s.combat.entities[2] = { hp: 200 + i }))
        await saving
    }
    assert.equal(taken(), 6, 'the state of an overtaken save is still a base for the next')
    await store.flushDeferred()
    assert.equal(taken(), 7)
    const state = reopened()
    assert.deepEqual([state.combat.entities[1].hp, state.combat.entities[2].hp], [103, 203])
    assert.deepEqual(store.load(1).state, state)
    // An ordinary request goes on from there.
    request((s) => void assert.equal(s.combat.entities[2].hp, 203))
})

test('saving a battle does not flatten its histories', async (t) => {
    const { store, request } = open(t),
        rows = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(4294967300 + i), make(i)]))
    request((s) => void (s.combat.elements = rows(200, (i) => ({ op: 1, uniqueId: String(i), tar_id: '9' }))))
    const report = (id) =>
            store.transact(1, 10705, (s) => writeEffect(s.combat, id, { op: 1, uniqueId: id, tar_id: '9' }, {}), {
                defer: true,
                fork: (base) => ({ ...base, combat: forkCombatJournal(base.combat, false, true) }),
            }),
        lazy = () =>
            store.read(1, (s) => sameHistory(s.combat, forkCombatJournal(s.combat, true), 'elements'), { cacheKey: {} })
    CombatLayout.verifyCarried = Store.verifyAccepted = false
    report('4294969000')
    assert.equal(lazy(), true)
    await store.flushDeferred()
    assert.equal(lazy(), true)
    report('4294969001')
    await store.flushDeferred()
    assert.equal(lazy(), true)
    assert.equal(Object.keys(store.load(1).state.combat.elements).length, 202)
})

test('a move right after connecting and older files are saved as before', async (t) => {
    const { store, reopened } = open(t),
        move = (x) =>
            store.transact(1, 11073, (s) => void (s.world.pos.x = x), {
                defer: true,
                fork: (base) => ({ ...base, world: { ...base.world, pos: { ...base.world.pos } } }),
                movementOnly: () => true,
            })
    store.setOnline(1, false)
    store.setOnline(1, true, 'second')
    move(21)
    store.flushPending()
    assert.equal(reopened().world.pos.x, 21)
    move(22)
    await store.flushDeferred()
    assert.equal(reopened().world.pos.x, 22)

    const old = new Store(':memory:', { layoutVersion: 4 })
    old.login('older', seed)
    old.setOnline(1, true, 'first')
    old.transact(1, 10705, (s) => void (s.flag = 5), { defer: true, fork: (base) => structuredClone(base) })
    old.flushPending()
    assert.equal(old.load(1).state.flag, 5)
    old.close()
})

test('data a request only opened stays shared with the next one', (t) => {
    const { store, request, short } = open(t)
    request((s) => void (s.flag = 0))
    request((s) => void s.flag++)
    const held = () =>
            store.read(1, (s) => [s.pets, s.tasks, s.journey.targets, s.player.sbag_infos.items], { cacheKey: {} }),
        before = held()
    assert.ok(before.every(Object.isFrozen))
    // Reading through the plain accessors copies all of it.
    const change = (s) => {
        assert.equal(s.pets.length + s.tasks.length + s.player.sbag_infos.items.length, 4)
        assert.equal(s.journey.targets[1].value, 1)
        s.flag++
    }
    assert.ok(short(change))
    held().forEach((value, i) => assert.equal(value, before[i]))
    // One edited pet replaces the list, but not the other pets.
    assert.ok(short((s) => void (s.pets[0].lv = 8)))
    const [pets, ...rest] = held()
    assert.ok(Object.isFrozen(pets))
    assert.equal(pets[1], before[0][1])
    assert.equal(pets[0].lv, 8)
    rest.forEach((value, i) => assert.equal(value, before[i + 1]))
})
