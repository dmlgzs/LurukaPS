import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'
import { applyLayoutUpgrade, planLayoutUpgrade } from '../src/layout-upgrade.js'
import { Store } from '../src/store.js'

const seed = (id) => ({
    player: {
        basic_info: { id, lv: 3 },
        heros_info: { heros: [{ guid: '1', conf_id: 1, pet_id: '9' }], battle_infos: [] },
        sbag_infos: { items: [{ guid: '5', itemid: 7, itemnum: id, itemtype: 3 }] },
        soulessence_infos: { soulessences: [] },
    },
    pets: [{ guid: '9', config_id: 3, hero_id: '1', lv: 2 }],
    ornaments: [],
    tasks: [{ task_id: 11, nodes: [], finish_nodes: [] }],
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 }, points: [4, 5] },
    home: { stage: 1, builds: [{ guid: 1, build_id: 2 }] },
    worldHabitatRuntime: { version: 1, map_id: 100, scene_epoch: 6 },
    battlePass: { version: 1, seasons: { '1:2': { level: 3 } } },
})
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-upgrade-')),
        file = path.join(dir, 'game.sqlite'),
        reference = new Store(':memory:', { layoutVersion: 5 })
    t.after(() => {
        reference.close()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const store = new Store(file, { layoutVersion: 5 })
    for (const name of ['a', 'b', 'c']) store.login(name, seed)
    store.close()
    const open = () => {
        const db = new Database(file)
        db.pragma('foreign_keys = ON')
        return db
    }
    const states = () => {
        const reader = new Store(file)
        try {
            return [1, 2, 3].map((id) => reader.load(id).state)
        } finally {
            reader.close()
        }
    }
    return { file, open, states, reference: reference.db }
}
// Give a table the shape an older version would have created.
function narrow(db, table, { drop = [], kinds = [] }) {
    const indexes = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL")
        .pluck()
        .all(table)
    let sql = db.prepare('SELECT sql FROM sqlite_master WHERE name=?').pluck().get(table)
    for (const kind of kinds) {
        assert(sql.includes(`'${kind}'`), kind)
        db.prepare(`DELETE FROM ${table} WHERE kind=?`).run(kind)
        sql = sql.replace(`,'${kind}'`, '').replace(`'${kind}',`, '')
    }
    db.exec(sql.replace(/^CREATE TABLE "?\w+"?/, 'CREATE TABLE narrow_'))
    db.exec(`INSERT INTO narrow_ SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE narrow_ RENAME TO ${table}`)
    for (const statement of indexes) db.exec(statement)
    for (const column of drop) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
}

test('a current database needs nothing and is left alone', (t) => {
    const { file, open, reference } = fixture(t),
        db = open()
    assert.equal(applyLayoutUpgrade(db, reference).pending, false)
    db.close()
    const bytes = fs.readFileSync(file),
        again = open()
    applyLayoutUpgrade(again, reference)
    again.close()
    assert.deepEqual(fs.readFileSync(file), bytes)
})

test('a missing column loads but cannot be saved until it is added', (t) => {
    const { file, open, states, reference } = fixture(t),
        before = states()
    let db = open()
    db.exec('ALTER TABLE pets DROP COLUMN extra')
    db.close()
    const level = () => {
        const store = new Store(file)
        try {
            store.transact(1, 1, (state) => void state.pets[0].lv++)
            return store.load(1).state.pets[0].lv
        } finally {
            store.close()
        }
    }
    assert.throws(level, /no column named extra/)
    db = open()
    const plan = applyLayoutUpgrade(db, reference)
    assert.deepEqual([plan.add, plan.rebuild], [[['pets', 'extra']], []])
    db.close()
    assert.deepEqual(states(), before)
    assert.equal(level(), 3)
})

test('new kinds, columns, tables and indexes arrive together without changing a player', (t) => {
    const { open, states, reference, file } = fixture(t)
    let db = open()
    narrow(db, 'activities', { kinds: ['kiboTourPresentationSignature'], drop: ['tour_signature'] })
    narrow(db, 'items', { drop: ['extra'] })
    db.exec('DROP TABLE pet_eggs; DROP INDEX home_next')
    db.exec("ALTER TABLE activities ADD COLUMN later TEXT; UPDATE activities SET later='kept'")
    const rows = db.prepare('SELECT count(*) FROM activities').pluck().get()
    assert(rows > 0)
    const plan = applyLayoutUpgrade(db, reference)
    assert.deepEqual(plan.create, ['pet_eggs'])
    assert.deepEqual(plan.rebuild, ['activities'])
    assert.deepEqual(plan.add, [['items', 'extra']])
    assert(plan.index.includes('home_next'))
    assert(plan.notes.some((note) => note.includes('activities.later')))
    assert.equal(db.prepare("SELECT count(*) FROM activities WHERE later='kept'").pluck().get(), rows)
    assert.equal(planLayoutUpgrade(db, reference).pending, false)
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    db.prepare(
        "INSERT INTO activities(account_id,kind,source_key,ordinal) VALUES(1,'kiboTourPresentationSignature','head',9)",
    ).run()
    db.prepare('DELETE FROM activities WHERE ordinal=9').run()
    assert.throws(
        () => db.prepare("INSERT INTO activities(account_id,kind,source_key,ordinal) VALUES(1,'nonsense','x',9)").run(),
        /CHECK/,
    )
    db.close()
    assert.deepEqual(
        states().map((state) => state.player.basic_info.id),
        [1, 2, 3],
    )
    const store = new Store(file)
    store.transact(2, 1, (state) => void (state.kiboTourPresentationSignature = 'signed'))
    assert.equal(store.load(2).state.kiboTourPresentationSignature, 'signed')
    store.close()
})

test('a failed upgrade leaves the database as it was', (t) => {
    const { file, open, reference } = fixture(t)
    let db = open()
    narrow(db, 'activities', { kinds: ['kiboTourPresentationSignature'] })
    db.exec('ALTER TABLE items DROP COLUMN extra')
    db.exec('CREATE TABLE activities__next(x)')
    db.close()
    const before = fs.readFileSync(file)
    db = open()
    assert.throws(() => applyLayoutUpgrade(db, reference), /already exists/)
    db.close()
    assert.deepEqual(fs.readFileSync(file), before)
})

const messages = () => {
    const lines = []
    return {
        lines,
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
    }
}

test('metadata an older file kept elsewhere moves over without loss', async (t) => {
    const { file, open, reference } = fixture(t),
        added = [
            'worldEnemyRespawns.by_map',
            'worldEnemyRespawns',
            'worldDailyCollectionClock',
            'worldHabitatRuntime',
            'worldEventAdmissionOrder',
            'worldObjectAoi',
            'ecology',
        ]
    fs.rmSync(file)
    new Store(file, { layoutVersion: 5 }).close()
    const db = open()
    narrow(db, 'world_progress', { kinds: added, drop: ['scene_epoch'] })
    narrow(db, 'activities', { kinds: ['kiboTourPresentationSignature'], drop: ['tour_signature'] })
    narrow(db, 'mall', { kinds: ['mall.novicePack'], drop: ['pack_status'] })
    db.close()
    // Write through the old shape, as the older version left it.
    const expected = {
        ...seed(1),
        worldEventAdmissionOrder: 4,
        worldDailyCollectionClock: { version: 1, next_time: 123 },
        worldEnemyRespawns: {
            version: 1,
            revision: 2,
            entries: {},
            by_map: { 100: ['77'], 101: [] },
            pending_maps: [100],
            blocked_maps: [],
        },
        worldObjectAoi: { agents: {}, scene: { map_id: 100 }, connection_hash: 'test' },
        ecology: { visible: [5, 3], events: {}, refreshed_at: 10 },
        kiboTourPresentationSignature: 'signed',
        mall: { novicePack: { id: 1, status: 2, loginDays: [1] } },
    }
    const old = new Store(file)
    old.login('a', () => expected)
    assert.equal(old.db.prepare("SELECT count(*) FROM world_progress WHERE kind='ecology'").pluck().get(), 0)
    old.close()

    const log = messages(),
        store = await Store.openServer(file, {}, log)
    try {
        assert.equal(planLayoutUpgrade(store.db, reference).pending, false)
        assert.deepEqual(store.load(1).state, expected)
        const edit = (state) => {
            state.ecology.refreshed_at = 11
            state.worldHabitatRuntime.scene_epoch++
            state.worldEnemyRespawns.by_map[101].push('78')
            state.mall.novicePack.status = 3
            state.kiboTourPresentationSignature += '!'
        }
        edit(expected)
        store.transact(1, 1, edit, { defer: true })
        await store.flushDeferred()
    } finally {
        await store.closeAsync()
    }
    assert(log.lines.some((line) => line.includes('world_progress (rebuilt)')))
    const backups = path.join(path.dirname(file), 'backups')
    assert.equal(fs.readdirSync(backups).length, 1)
    const saved = new Store(path.join(backups, fs.readdirSync(backups)[0]))
    assert.equal(saved.load(1).state.ecology.refreshed_at, 10)
    saved.close()

    // The second start finds nothing to do and makes no second copy.
    const again = messages(),
        reopened = await Store.openServer(file, {}, again)
    try {
        assert.deepEqual(reopened.load(1).state, expected)
        assert.equal(
            reopened.db.prepare('SELECT scene_epoch FROM world_progress WHERE scene_epoch IS NOT NULL').pluck().get(),
            7,
        )
    } finally {
        await reopened.closeAsync()
    }
    assert(!again.lines.some((line) => line.includes('layout')))
    assert.equal(fs.readdirSync(backups).length, 1)
})

test('a field that lived in the JSON column moves to its new column', async (t) => {
    const { file, open, states } = fixture(t),
        before = states()
    const db = open()
    db.exec(
        "UPDATE pets SET extra=json_set(coalesce(extra,'{}'),'$.lv',lv) WHERE kind='pets'; ALTER TABLE pets DROP COLUMN lv",
    )
    db.close()
    const store = await Store.openServer(file, {}, messages())
    try {
        assert.deepEqual(
            [1, 2, 3].map((id) => store.load(id).state),
            before,
        )
        store.transact(1, 1, (state) => void state.pets[0].lv++)
        assert.equal(store.load(1).state.pets[0].lv, 3)
        assert.deepEqual(
            store.db.prepare("SELECT lv,json_extract(extra,'$.lv') FROM pets ORDER BY account_id").raw().all(),
            [
                [3, null],
                [2, null],
                [2, null],
            ],
        )
    } finally {
        await store.closeAsync()
    }
    // A stale copy left in extra would make this read fail.
    const reread = states()
    assert.deepEqual([reread[0].pets[0].lv, reread[1].pets[0].lv], [3, 2])
    assert(!fs.existsSync(path.join(path.dirname(file), 'backups')))
})

test('damage is reported instead of being filled with empty columns', async (t) => {
    const { file, open } = fixture(t)
    const db = open()
    db.exec('ALTER TABLE players DROP COLUMN world_context')
    db.close()
    const before = fs.readFileSync(file)
    await assert.rejects(Store.openServer(file, {}, messages()), /Damaged player table: missing column world_context/)
    assert.deepEqual(fs.readFileSync(file), before)
})

test('rebuilding keeps triggers and refuses a table others refer to', (t) => {
    const { open, reference } = fixture(t),
        db = open()
    narrow(db, 'activities', { kinds: ['kiboTourPresentationSignature'] })
    db.exec('CREATE TRIGGER local_rule AFTER INSERT ON activities BEGIN SELECT 1; END')
    applyLayoutUpgrade(db, reference)
    assert.equal(db.prepare("SELECT tbl_name FROM sqlite_master WHERE name='local_rule'").pluck().get(), 'activities')
    narrow(db, 'activities', { kinds: ['kiboTourPresentationSignature'] })
    db.exec('CREATE TABLE child(id REFERENCES activities(kind))')
    assert.throws(() => applyLayoutUpgrade(db, reference), /referenced and cannot be rebuilt/)
    db.close()
})
