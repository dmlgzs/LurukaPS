import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CombatLayout } from '../src/combat-layout.js'
import { changedFields, queryDraft } from '../src/query-draft.js'
import { Store } from '../src/store.js'

const seed = () => ({
    player: {
        basic_info: { id: 1, lv: 5 },
        heros_info: { heros: [], battle_infos: [{ hero_id: '11', hp: 90 }] },
    },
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
    assert.ok(taken.filter(Boolean).length >= 22, taken.join())
    assert.deepEqual(store.load(1).state, expected)
    const order = Object.keys(reopened())
    assert.ok(order.indexOf('second') < order.indexOf('first'), 'a field added again comes last')
    assert.deepEqual(reopened(), expected)
    // Anything it does not know is still saved in full.
    for (const change of [
        (s) => void (s.player.basic_info.lv = 6),
        (s) => void (s.world.weather = 2),
        (s) => void (s.combat.runtimeEpoch = 5),
        (s) => void (s.nextItemGuid = '77'),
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
