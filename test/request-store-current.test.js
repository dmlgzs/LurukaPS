import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'
import { RequestKernel } from '../src/request-kernel.js'
import { RequestEffects } from '../src/request-effects.js'
import { readDraftField } from '../src/query-draft.js'
import { storedPlayer } from './stored-player-fixture.js'

function fixture(filename = ':memory:') {
    const store = new Store(filename, { layoutVersion: 5 })
    for (const id of [1, 2]) {
        store.login('request-row-' + id, () => ({
            player: {
                basic_info: { id },
                sbag_infos: {
                    items: Array.from({ length: 1000 }, (_, i) => ({
                        guid: String(i + 1),
                        itemid: i + 10000,
                        itemtype: 3,
                        itemnum: 30,
                    })),
                },
            },
            ornaments: [{ guid: 60, id: 1462011, lv: 0, infos: [{ id: 5, value: 3 }], future: { retained: true } }],
            world: { map_id: 100 },
        }))
        store.setOnline(id, true, 'row-owner-' + id)
    }
    const reads = []
    const kernel = new RequestKernel({
        repository: { open: (...args) => store.openRequest(...args) },
        effects: new RequestEffects([
            {
                id: 'consume-on-accepted-enhancement',
                facts: ['enhanced'],
                run(work, changes) {
                    const item = work.get('player.sbag_infos.items', '1')
                    work.patch('player.sbag_infos.items', '1', { itemnum: item.itemnum - changes.facts.length })
                },
            },
        ]),
        project(view) {
            reads.push(view.rows.map((row) => [row.source, row.key, row.fields]))
            return view.get('ornaments', 60)
        },
    })
    const upgrade = (work) => {
        work.patch('ornaments', 60, { lv: work.get('ornaments', 60).lv + 1 })
        work.fact('enhanced', { guid: 60 })
    }
    return { store, kernel, reads, upgrade }
}
test('native kernel transactions preserve Store rollback and reject async business without creating row work', () => {
    const { store } = fixture(),
        kernel = new RequestKernel()
    try {
        const before = store.load(1).state
        assert.throws(
            () =>
                kernel.transact(
                    1,
                    store,
                    11073,
                    (state) => {
                        state.world.pos = { x: 1, y: 2, z: 3 }
                        throw Error('native-abort')
                    },
                    { defer: true, fork: (base) => ({ ...base, world: { ...base.world } }) },
                ),
            /native-abort/,
        )
        assert.deepEqual(store.load(1).state, before)
        assert.equal(store.pending.size, 0)
        assert.throws(
            () => kernel.transact(1, store, 11073, async () => [], { defer: true, fork: (base) => ({ ...base }) }),
            /Asynchronous player transaction/,
        )
        assert.equal(store.pending.size, 0)
        const result = kernel.transact(
            1,
            store,
            11073,
            (state, _edit, base) => {
                assert.equal(base.world.pos, undefined)
                state.world.pos = { x: 4, y: 5, z: 6 }
                assert.throws(() => kernel.transact(1, store, 0, () => {}), /Nested player command/)
                return ['encoded-before-publication']
            },
            { defer: true, fork: (base) => ({ ...base, world: { ...base.world } }) },
        )
        assert.deepEqual(result, ['encoded-before-publication'])
        assert.deepEqual(store.pending.get(1).state.world.pos, { x: 4, y: 5, z: 6 })
        assert.equal(kernel.owners, 0)
    } finally {
        store.close()
    }
})
test('readonly runtime publication seals private roster and task copies without changing baseline values or current control', () => {
    const { store } = fixture()
    try {
        const snapshot = store.openRequest('1', { messageId: 9151, nativeDraft: true }),
            before = {
                player: {
                    heros_info: { heros: [{ guid: '11', lv: 2, infos: [{ id: 1, value: 4 }] }] },
                    group_mgrs: [{ type: 1, cur_group: 1, groups: [{ id: 1, control: '22' }] }],
                },
                tasks: [{ task_id: 1, nodes: [{ node_id: 1 }] }],
            },
            next = snapshot.readonlyRuntime(before)
        assert.notEqual(next, before)
        assert.deepEqual(next, before)
        assert.equal(Object.isFrozen(before.player.heros_info.heros), false)
        assert.equal(Object.isFrozen(before.player.group_mgrs), false)
        assert.equal(Object.isFrozen(before.tasks), false)
        assert(Object.isFrozen(next.tasks))
        assert(Object.isFrozen(next.tasks[0].nodes[0]))
        assert(Object.isFrozen(next.player.heros_info.heros))
        assert(Object.isFrozen(next.player.heros_info.heros[0].infos[0]))
        assert(Object.isFrozen(next.player.group_mgrs[0].groups[0]))
        assert.equal(next.player.group_mgrs[0].groups[0].control, '22')
        assert.equal(snapshot.readonlyRuntime(next), next, 'already readonly views need no new allocation')
        before.player.heros_info.heros[0].lv = 3
        assert.equal(next.player.heros_info.heros[0].lv, 2)
        before.tasks[0].nodes[0].node_id = 2
        assert.equal(next.tasks[0].nodes[0].node_id, 1)
    } finally {
        store.close()
    }
})
test('native deferred commands perform no storage projection and materialize only at the durable boundary', () => {
    const { store } = fixture(),
        original = CombatLayout.prototype.packRequestPaths
    let projections = 0
    const kernel = new RequestKernel({
        repository: { open: (owner, context) => store.openRequest(owner, context) },
        project: () => [],
    })
    try {
        store.transact(1, 0, (state) => {
            state.world.pos = { x: 0, y: 0, z: 0 }
        })
        CombatLayout.prototype.packRequestPaths = function (...args) {
            projections++
            return original.apply(this, args)
        }
        const saved = storedPlayer(store, 1),
            old = store.load(1).state
        for (let i = 1; i <= 4; i++) {
            const base = store.pending.get(1)?.state ?? old,
                runtime = { ...base, world: { ...base.world, pos: { x: i, y: 0, z: 0 } } }
            kernel.execute(1, (work) => work.patch('@state', 'world.pos', { value: runtime.world.pos }), {
                messageId: 11073,
                nativeDraft: true,
                reuseScene: true,
                defer: true,
                movementOnly: () => true,
                runtimeState: () => runtime,
            })
        }
        const accepted = store.pending.get(1)
        assert.throws(
            () =>
                kernel.execute(1, (work) => work.patch('@state', 'world.pos', { value: { x: () => 99 } }), {
                    messageId: 11073,
                    nativeDraft: true,
                    reuseScene: true,
                    defer: true,
                    runtimeState: () => ({}),
                }),
            (error) => error.name === 'DataCloneError',
        )
        assert.equal(store.pending.get(1), accepted)
        for (let i = 1; i <= 2; i++) {
            const base = store.pending.get(1).state,
                runtime = { ...base, futureData: { counter: i } }
            kernel.execute(1, (work) => work.patch('@state', 'futureData', { value: runtime.futureData }), {
                messageId: 11237,
                nativeDraft: true,
                reuseScene: true,
                defer: true,
                runtimeState: () => runtime,
            })
        }
        assert.equal(projections, 0)
        assert.equal(store.pending.get(1).state.world.pos.x, 4)
        assert.equal(store.pending.get(1).scene, undefined)
        assert.deepEqual(storedPlayer(store, 1), saved)
        assert.equal(old.world.pos.x, 0)
        kernel.execute(1, (work) => work.patch('ornaments', 60, { lv: 1 }), {
            messageId: 6021,
            asyncCommit: false,
            nativeDraft: true,
            reuseScene: true,
        })
        assert.equal(storedPlayer(store, 1).world.pos.x, 4)
        assert.equal(storedPlayer(store, 1).ornaments[0].lv, 1)
        assert.deepEqual(storedPlayer(store, 1).futureData, { counter: 2 })
        assert(!store.pending.has(1))
    } finally {
        CombatLayout.prototype.packRequestPaths = original
        store.close()
    }
})
test('source receipts isolate owners and acknowledge only the exact published generation', () => {
    const { store } = fixture()
    try {
        store.transact(1, 0, (state) => {
            state.world.pos = { x: 1, y: 0, z: 1 }
        })
        const receipt = store.requestSources(1)
        assert(receipt.has('world.pos'))
        assert.equal(store.requestSources(2).size, 0)
        store.transact(1, 0, (state) => {
            state.world.pos = { x: 2, y: 0, z: 1 }
        })
        store.acknowledgeRequestSources(1, receipt)
        assert(store.requestSources(1).has('world.pos'), 'newer source publication must survive an old acknowledgement')
        const current = store.requestSources(1)
        assert.throws(
            () =>
                store.transact(1, 0, (state) => {
                    state.world.pos = { x: 3, y: 0, z: 1 }
                    throw Error('abort-source')
                }),
            /abort-source/,
        )
        assert.deepEqual(store.requestSources(1), current)
        store.acknowledgeRequestSources(1, current)
        assert.equal(store.requestSources(1).size, 0)
    } finally {
        store.close()
    }
})
test('location-column journals preserve mixed pending core writes and fall back for extension coordinates', () => {
    const { store } = fixture()
    const kernel = new RequestKernel({
        repository: { open: (owner, context) => store.openRequest(owner, context) },
        project: () => [],
    })
    try {
        store.transact(1, 0, (state) => {
            state.world.pos = { x: 1, y: 2, z: 3 }
            state.world.pause = { operate: false, game_time: '0' }
        })
        store.transact(
            1,
            0,
            (state) => {
                state.player.basic_info.gold = 7
            },
            { defer: true },
        )
        const before = store.openRequest('1', { messageId: 11073 }).read('player.sbag_infos.items', '1')
        kernel.execute(
            1,
            (work) => {
                work.patch('@state', 'world.pos', { value: { x: 4, y: 5, z: 6 } })
                work.patch('@state', 'world.angle', { value: 20 })
                work.patch('@state', 'world.fall_recovery', { value: { version: 1, generation: 1 } })
            },
            { messageId: 11073, asyncCommit: false, contextFields: true },
        )
        assert.deepEqual(storedPlayer(store, 1).world.pos, { x: 4, y: 5, z: 6 })
        assert.equal(storedPlayer(store, 1).player.basic_info.gold, 7)
        assert.deepEqual(storedPlayer(store, 1).world.pause, { operate: false, game_time: '0' })
        assert.deepEqual(storedPlayer(store, 1).world.fall_recovery, { version: 1, generation: 1 })
        assert.equal(store.openRequest('1', { messageId: 11073 }).read('player.sbag_infos.items', '1'), before)
        kernel.execute(1, (work) => work.patch('@state', 'world.pos', { value: { x: 4.5, y: 5, z: 6, future: 9 } }), {
            messageId: 11073,
            asyncCommit: false,
        })
        assert.deepEqual(storedPlayer(store, 1).world.pos, { x: 4.5, y: 5, z: 6, future: 9 })
    } finally {
        store.close()
    }
})

test('deferred row publication performs no SQL and joins a later durable commit atomically', () => {
    const f = fixture()
    try {
        f.store.transact(1, 0, (state) => {
            state.world.pos = { x: 1, y: 2, z: 3 }
        })
        const base = f.store.load(1).state,
            runtime = { ...base, world: { ...base.world, pos: { x: 4, y: 5, z: 6 } } },
            revision = f.store.playerById.get(1).revision
        f.kernel.execute(1, (work) => work.patch('@state', 'world.pos', { value: runtime.world.pos }), {
            messageId: 11073,
            defer: true,
            logDeferred: true,
            runtimeState: () => runtime,
        })
        const pending = f.store.pending.get(1)
        assert(pending.scene)
        assert.equal(f.store.playerById.get(1).revision, revision)
        assert.deepEqual(storedPlayer(f.store, 1).world.pos, { x: 1, y: 2, z: 3 })
        assert.deepEqual(f.store.load(1).state.world.pos, { x: 4, y: 5, z: 6 })
        f.store.db.exec(
            "CREATE TRIGGER reject_deferred_rows BEFORE UPDATE ON items BEGIN SELECT RAISE(ABORT,'deferred prefix rejected'); END",
        )
        assert.throws(() => f.kernel.execute(1, f.upgrade, { messageId: 6021 }), /deferred prefix rejected/)
        assert.equal(f.store.pending.get(1), pending)
        assert.equal(f.store.load(1).state.ornaments[0].lv, 0)
        f.store.db.exec('DROP TRIGGER reject_deferred_rows')
        f.kernel.execute(1, f.upgrade, { messageId: 6021 })
        assert(!f.store.pending.has(1))
        assert.deepEqual(storedPlayer(f.store, 1).world.pos, { x: 4, y: 5, z: 6 })
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lv, 1)
        assert.deepEqual(
            f.store.db
                .prepare('SELECT message_id FROM request_log WHERE account_id=1 ORDER BY id DESC LIMIT 2')
                .pluck()
                .all(),
            [6021, 11073],
        )
        assert.equal(storedPlayer(f.store, 2).ornaments[0].lv, 0)
    } finally {
        f.store.close()
    }
})

test('context member journals preserve unrelated context fields through deferred flush', () => {
    const f = fixture()
    try {
        f.store.transact(1, 0, (state) => {
            state.world.client_loaded = true
            state.world.pause = false
            state.world.fall_recovery = { ground: { x: 3 } }
        })
        const before = f.store.load(1).state,
            runtime = { ...before, world: { ...before.world, pause: true } }
        f.kernel.execute(1, (work) => work.patch('@state', 'world.pause', { value: true }), {
            messageId: 10786,
            contextFields: true,
            defer: true,
            runtimeState: () => runtime,
        })
        f.store.flushPending()
        const saved = storedPlayer(f.store, 1)
        assert.equal(saved.world.pause, true)
        assert.equal(saved.world.client_loaded, true)
        assert.deepEqual(saved.world.fall_recovery, { ground: { x: 3 } })
        assert.equal(before.world.pause, false)
        assert.equal(f.store.load(1).state.world.pause, true)
    } finally {
        f.store.close()
    }
})

test('actor invalidation retires persisted legacy energy specifications only after a successful commit', () => {
    const f = fixture(),
        id = '72912296824799249'
    try {
        f.store.transact(1, 0, (state) => {
            state.combat = {
                map_id: 100,
                runtimeEpoch: 1,
                energyModel: 3,
                energyActorKey: id,
                energySpecs: { [id]: { kind: 'hero', owner: id, maxSp: 100, bases: { 6: 100 } } },
            }
        })
        const before = storedPlayer(f.store, 1).combat.energySpecs,
            change = (work) => {
                work.dirtyActor(id)
                f.upgrade(work)
            }
        assert(before)
        f.store.db.exec(
            "CREATE TRIGGER reject_energy_retirement BEFORE UPDATE ON items BEGIN SELECT RAISE(ABORT,'energy retirement rejected'); END",
        )
        assert.throws(() => f.kernel.execute(1, change, { messageId: 6021 }), /energy retirement rejected/)
        assert.deepEqual(storedPlayer(f.store, 1).combat.energySpecs, before)
        f.store.db.exec('DROP TRIGGER reject_energy_retirement')
        f.kernel.execute(1, change, { messageId: 6021 })
        const saved = storedPlayer(f.store, 1)
        assert.equal(saved.combat.energySpecs, undefined)
        assert.equal(saved.combat.energyActorKey, undefined)
        assert.equal(saved.ornaments[0].lv, 1)
        assert.equal(f.store.load(1).state.combat.energySpecs, undefined)
    } finally {
        f.store.close()
    }
})

test('row kernel commits exact collection changes and retains old views, unknown fields and other accounts', () => {
    const f = fixture()
    try {
        const before = f.store.read(1, (state) => ({
            gear: readDraftField(state, 'ornaments'),
            items: readDraftField(state.player, 'sbag_infos').items,
        }))
        const result = f.kernel.execute(1, f.upgrade, { messageId: 6021 })
        assert.equal(result.lv, 1)
        assert.equal(before.gear[0].lv, 0)
        assert.equal(before.items[0].itemnum, 30)
        assert.deepEqual(result.future, { retained: true })
        assert.deepEqual(f.reads, [
            [
                ['ornaments', '60', ['lv']],
                ['player.sbag_infos.items', '1', ['itemnum']],
            ],
        ])
        const saved = storedPlayer(f.store, 1)
        assert.equal(saved.ornaments[0].lv, 1)
        assert.equal(saved.player.sbag_infos.items[0].itemnum, 29)
        assert.equal(saved.player.sbag_infos.items[999].itemnum, 30)
        assert.equal(storedPlayer(f.store, 2).ornaments[0].lv, 0)
        assert.equal(
            f.store.db.prepare('SELECT count(*) AS n FROM request_log WHERE account_id=1 AND message_id=6021').get().n,
            1,
        )
        const revision = f.store.db.prepare('SELECT revision FROM players WHERE account_id=1').get().revision
        f.store.transact(
            1,
            99,
            (state) => {
                state.ornaments[0].lock = true
            },
            { local: true, managedRows: true },
        )
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lv, 1, 'legacy commands see the row commit')
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lock, true)
        assert.equal(f.store.db.prepare('SELECT revision FROM players WHERE account_id=1').get().revision, revision + 1)
        assert.equal(f.kernel.execute(1, f.upgrade, { messageId: 6021 }).lv, 2, 'row commands see legacy commits')
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lock, true)
    } finally {
        f.store.close()
    }
})

test('encoding failure and a later SQL constraint roll back all rows, audit and live cache', () => {
    const f = fixture()
    try {
        const before = JSON.stringify(storedPlayer(f.store, 1)),
            project = f.kernel.project
        f.kernel.project = () => {
            throw Error('codec rejected')
        }
        assert.throws(() => f.kernel.execute(1, f.upgrade, { messageId: 6021 }), /codec rejected/)
        f.kernel.project = project
        f.store.db.exec(
            "CREATE TRIGGER reject_request_material BEFORE UPDATE ON items WHEN NEW.quantity=29 BEGIN SELECT RAISE(ABORT,'material rejected'); END",
        )
        assert.throws(() => f.kernel.execute(1, f.upgrade, { messageId: 6021 }), /material rejected/)
        assert.equal(JSON.stringify(storedPlayer(f.store, 1)), before)
        assert.equal(f.store.load(1).state.ornaments[0].lv, 0)
        assert.equal(
            f.store.db.prepare('SELECT count(*) AS n FROM request_log WHERE account_id=1 AND message_id=6021').get().n,
            0,
        )
        f.store.db.exec('DROP TRIGGER reject_request_material')
        assert.equal(f.kernel.execute(1, f.upgrade, { messageId: 6021 }).lv, 1)
    } finally {
        f.store.close()
    }
})

test('row requests include the deferred prefix and reject membership, key and binding changes before commit', () => {
    const f = fixture()
    try {
        f.store.transact(
            1,
            99,
            (state) => {
                state.ornaments[0].lv = 4
            },
            { defer: true, logDeferred: true },
        )
        const project = f.kernel.project
        f.kernel.project = () => {
            throw Error('prefix codec failed')
        }
        assert.throws(() => f.kernel.execute(1, f.upgrade, { messageId: 6021 }), /prefix codec failed/)
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lv, 0, 'a failed new command does not flush its old prefix')
        assert.equal(f.store.load(1).state.ornaments[0].lv, 4)
        assert(f.store.pending.has(1))
        f.kernel.project = project
        assert.equal(f.kernel.execute(1, f.upgrade, { messageId: 6021 }).lv, 5)
        assert.deepEqual(
            f.store.db.prepare('SELECT message_id FROM request_log WHERE account_id=1 ORDER BY id').pluck().all(),
            [99, 6021],
        )
        for (const change of [
            (work) => work.remove('ornaments', 60),
            (work) => work.insert('ornaments', 61, { guid: 61, id: 1462011, lv: 0 }),
            (work) => work.patch('ornaments', 60, { guid: 61 }),
            (work) => work.patch('ornaments', 60, { wear_hero: '123' }),
        ])
            assert.throws(() => f.kernel.execute(1, change, { messageId: 6021 }), /preserve|Binding/)
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lv, 5)
    } finally {
        f.store.close()
    }
})

test('editing gear retains the exact unrelated bag view rather than preparing that collection again', () => {
    const f = fixture()
    try {
        const bag = f.store.read(1, (state) => readDraftField(state.player, 'sbag_infos').items)
        const row = f.kernel.execute(1, (work) => work.patch('ornaments', 60, { lv: 1 }), { messageId: 6021 })
        assert.equal(row.lv, 1)
        const current = f.store.read(1, (state) => readDraftField(state.player, 'sbag_infos').items)
        assert.equal(current, bag)
        assert.deepEqual(f.reads, [[['ornaments', '60', ['lv']]]])
    } finally {
        f.store.close()
    }
})

test('written state partitions reuse core, extension and progress codecs without replacing unrelated data', () => {
    const f = fixture()
    try {
        for (const id of [1, 2])
            f.store.transact(id, 0, (state) => {
                Object.assign(state.player.basic_info, { gold: 100, diamond: 3, retainedProfile: { legacy: true } })
                state.player.attr_infos = {
                    attrs: [
                        { attr_id: 1, attr_val: '3' },
                        { attr_id: 2, attr_val: '100' },
                        { attr_id: 3, attr_val: '40' },
                        { attr_id: 567, attr_val: '12' },
                    ],
                }
                state.journey = {
                    targets: { 1: { value: 0, complete: false, claimed: false } },
                    tasks: {},
                    targetRevision: 1,
                }
                state.achievements = { entries: {}, lastAwardPoint: 0 }
            })
        const edits = (read, put) => {
            put('player.basic_info', { ...read('player.basic_info'), gold: 80 })
            put('player.attr_infos', {
                attrs: read('player.attr_infos').attrs.map((row) =>
                    row.attr_id === 2 ? { ...row, attr_val: '80' } : row,
                ),
            })
            put('ornamentEnhanceProgress', { version: 1, count: 1, revision: 1 })
            put('resourceSpendingProgress', { version: 1, revision: 1, counts: { '10:2': '20' } })
            put('journey', {
                ...read('journey'),
                targetRevision: 2,
                targets: { 1: { value: 1, complete: true, claimed: false } },
            })
            put('achievements', {
                entries: { 5050020: { value: 1, finishTime: 0, claimed: false } },
                lastAwardPoint: 0,
            })
        }
        f.kernel.execute(
            1,
            (work) =>
                edits(
                    (path) => work.get('@state', path).value,
                    (path, value) => work.patch('@state', path, { value }),
                ),
            { messageId: 6021 },
        )
        f.store.transact(2, 6021, (state) =>
            edits(
                (path) => path.split('.').reduce((value, field) => value[field], state),
                (path, value) => {
                    const parts = path.split('.'),
                        field = parts.pop(),
                        parent = parts.reduce((value, key) => value[key], state)
                    parent[field] = structuredClone(value)
                },
            ),
        )
        const current = storedPlayer(f.store, 1),
            legacy = storedPlayer(f.store, 2)
        for (const field of [
            'journey',
            'achievements',
            'ornamentEnhanceProgress',
            'resourceSpendingProgress',
            'ornaments',
        ])
            assert.deepEqual(current[field], legacy[field], field)
        const { id: a, ...basicA } = current.player.basic_info,
            { id: b, ...basicB } = legacy.player.basic_info
        assert.deepEqual(basicA, basicB)
        assert.deepEqual(current.player.attr_infos, legacy.player.attr_infos)
        assert.deepEqual(current.player.sbag_infos, legacy.player.sbag_infos)
        assert.deepEqual(current.world, legacy.world)
        f.store.transact(1, 0, (state) => assert.equal(state.journey.targets[1].value, 1), { local: true })
    } finally {
        f.store.close()
    }
})

test('dictionary progress membership, header updates and deferred prefixes commit together', () => {
    const f = fixture()
    try {
        f.store.transact(1, 0, (state) => {
            state.achievements = { entries: {}, lastAwardPoint: 0 }
            state.player.basic_info.gold = 100
            state.world.pos = { x: 1, y: 2, z: 3 }
        })
        f.store.transact(
            1,
            11234,
            (state) => {
                state.world.pos.x = 4
            },
            { defer: true, logDeferred: true },
        )
        f.kernel.execute(
            1,
            (work) => {
                work.insert('achievements.entries', 5050020, { value: 1, finishTime: 0, claimed: false })
                work.patch('achievements', 'head', { lastAwardPoint: 2 })
                work.patch('@state', 'player.basic_info', {
                    value: { ...work.get('@state', 'player.basic_info').value, gold: 80 },
                })
                work.patch('@state', 'ornamentEnhanceProgress', { value: { version: 1, count: 1, revision: 1 } })
            },
            { messageId: 6021 },
        )
        const saved = storedPlayer(f.store, 1)
        assert.deepEqual(saved.world.pos, { x: 4, y: 2, z: 3 })
        assert.deepEqual(saved.achievements.entries[5050020], { value: 1, finishTime: 0, claimed: false })
        assert.equal(saved.achievements.lastAwardPoint, 2)
        assert.equal(saved.player.basic_info.gold, 80)
        assert.equal(saved.ornamentEnhanceProgress.count, 1)
        assert(!f.store.pending.has(1))
        assert.deepEqual(
            f.store.db
                .prepare('SELECT message_id FROM request_log WHERE account_id=1 ORDER BY id DESC LIMIT 2')
                .pluck()
                .all(),
            [6021, 11234],
        )
    } finally {
        f.store.close()
    }
})

test('partial composed-column writes are rejected instead of dropping unrelated allocator, profile or world fields', () => {
    const f = fixture()
    try {
        f.store.transact(1, 0, (state) => {
            state.nextItemGuid = '100'
            state.nextPetSequence = 21
            state.world.client_loaded = true
            state.world.pause = false
        })
        const before = storedPlayer(f.store, 1)
        for (const [path, value] of [
            ['nextItemGuid', '101'],
            ['player.basic_info.gold', 30],
            ['world.pause', true],
        ])
            assert.throws(
                () => f.kernel.execute(1, (work) => work.patch('@state', path, { value }), { messageId: 6021 }),
                /complete composed column/,
            )
        assert.deepEqual(storedPlayer(f.store, 1), before)
    } finally {
        f.store.close()
    }
})

test('file-backed writer publishes before the next owner command and retains rollback across a failed batch', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-request-store-')),
        f = fixture(path.join(dir, 'test.sqlite'))
    try {
        const old = f.store.read(1, (state) => readDraftField(state, 'ornaments'))
        const first = f.kernel.execute(1, f.upgrade, { messageId: 6021 }),
            second = f.kernel.execute(1, f.upgrade, { messageId: 6021 })
        assert.equal(typeof first.then, 'function')
        assert.equal((await first).lv, 1)
        assert.equal((await second).lv, 2)
        assert.equal(old[0].lv, 0)
        f.store.db.exec(
            "CREATE TRIGGER reject_row_worker BEFORE UPDATE ON items WHEN NEW.quantity=27 BEGIN SELECT RAISE(ABORT,'worker material rejected'); END",
        )
        await assert.rejects(f.kernel.execute(1, f.upgrade, { messageId: 6021 }), /worker material rejected/)
        assert.equal(storedPlayer(f.store, 1).ornaments[0].lv, 2)
        assert.equal(f.store.load(1).state.player.sbag_infos.items[0].itemnum, 28)
        assert.equal(
            f.store.db.prepare('SELECT count(*) AS n FROM request_log WHERE account_id=1 AND message_id=6021').get().n,
            2,
        )
        f.store.db.exec('DROP TRIGGER reject_row_worker')
        assert.equal((await f.kernel.execute(1, f.upgrade, { messageId: 6021 })).lv, 3)
    } finally {
        await f.store.closeAsync()
        assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()))
        assert(path.basename(dir).startsWith('lurukaps-request-store-'))
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
        fs.rmdirSync(dir)
    }
})
