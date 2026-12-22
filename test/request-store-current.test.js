import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Store } from '../src/store.js'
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
