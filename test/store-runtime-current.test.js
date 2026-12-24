import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { base } from '../src/config.js'
import { Store } from '../src/store.js'

function fixture(t, options) {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(base, 'data/runtime-'))
    const file = path.join(dir, 'player.sqlite')
    const store = new Store(file, { flushIntervalMs: 60000, ...options })
    t.after(() => {
        if (store.db.open) store.close()
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
        fs.rmdirSync(dir)
    })
    const { id } = store.login('owner', () => ({ n: 0 }))
    return { store, id, file, disk: () => JSON.parse(store.playerById.get(id).state) }
}
test('damage element attribution survives flush and relogin but not a process restart', async (t) => {
    const { store, id, file, disk } = fixture(t)
    const put = (n, options) =>
        store.transact(
            id,
            1,
            (s) => {
                s.combat = {
                    map_id: 100,
                    runtimeEpoch: 5,
                    entities: { enemy: { hp: 5 } },
                    breakDamageElements: { uid: { generation: n } },
                    serverBreakHurtReceipts: { done: true },
                    hurt_receipts: { scope: 'x' },
                }
            },
            options,
        )
    put(1)
    assert.equal(disk().combat.breakDamageElements, undefined)
    put(2, { defer: true })
    const first = store.flushDeferred()
    put(3, { defer: true })
    await first
    assert.equal(store.load(id).state.combat.breakDamageElements.uid.generation, 3)
    store.flushPending()
    assert.equal(disk().combat.breakDamageElements, undefined)
    const read = () => store.login('owner').state.combat.breakDamageElements.uid.generation
    assert.equal(read(), 3)
    assert.throws(
        () =>
            store.transact(id, 2, (s) => {
                s.combat.breakDamageElements.uid.generation = 99
                throw Error('rollback')
            }),
        /rollback/,
    )
    assert.equal(read(), 3)
    put(4, { defer: true, persistWhen: () => true })
    assert.equal(read(), 4)
    store.close()
    const reopened = new Store(file)
    try {
        const c = reopened.load(id).state.combat
        assert.equal(c.breakDamageElements, undefined)
        assert.equal(c.entities.enemy.hp, 5)
        assert(c.serverBreakHurtReceipts.done)
        assert.equal(c.hurt_receipts.scope, 'x')
    } finally {
        reopened.close()
    }
})

test('large legacy roots split atomically, avoid unchanged combat writes and return inline after shrinking', async (t) => {
    const { store, id, file } = fixture(t, { layoutVersion: 4 })
    const large = 'x'.repeat(70000)
    const legacy = {
        pets: [{ n: 1, blob: large }],
        worldObjects: { large },
        player: { basic_info: { id } },
        combat: { map_id: 100, entities: {}, breakDamageElements: { old: { generation: 1 } } },
    }
    store.db.prepare('UPDATE players SET state=? WHERE account_id=?').run(JSON.stringify(legacy), id)
    store.db.exec('DROP TABLE player_sections;PRAGMA user_version=3')
    store.close()
    const db = new Store(file)

    const sections = () =>
        db.db.prepare('SELECT name,payload FROM player_sections WHERE account_id=? ORDER BY name').all(id)
    const row = () => db.playerById.get(id)
    const hit = () =>
        db.transact(
            id,
            10705,
            (s) => {
                s.combat.hp = 30
            },
            { defer: true, fork: (base) => ({ ...base, combat: { ...base.combat } }) },
        )
    try {
        const loaded = db.load(id).state
        assert.equal(loaded.combat.breakDamageElements, undefined)
        assert.deepEqual(loaded.pets, legacy.pets)
        assert.equal(sections().length, 0)
        hit()
        await db.flushDeferred()
        assert.deepEqual(
            sections().map((x) => x.name),
            ['pets', 'worldObjects'],
        )
        assert(row().state.length < 1000)
        assert.equal(
            db.read(id, (s) => s.pets[0].n),
            1,
        )
        db.db.exec(
            "CREATE TRIGGER stop_sections BEFORE UPDATE ON player_sections BEGIN SELECT RAISE(ABORT,'unexpected section update'); END",
        )
        hit()
        const saved = db.pending.get(id).state.pets
        const stringify = JSON.stringify
        let encoded = 0
        JSON.stringify = function (o, ...args) {
            if (o === saved || o?.pets === saved) encoded++
            return stringify(o, ...args)
        }
        try {
            await db.flushDeferred()
        } finally {
            JSON.stringify = stringify
        }
        assert.equal(encoded, 0)
        const before = row()
        assert.throws(
            () =>
                db.transact(id, 5, (s) => {
                    s.pets[0].n = 2
                    s.combat.hp = 1
                }),
            /unexpected section update/,
        )
        assert.deepEqual(row(), before)
        assert.equal(db.load(id).state.pets[0].n, 1)
        db.db.exec('DROP TRIGGER stop_sections')
        db.transact(
            id,
            6,
            (s) => {
                s.pets[0].n = 3
            },
            { defer: true },
        )
        await db.flushDeferred()
        assert.equal(db.load(id).state.pets[0].n, 3)
        db.transact(
            id,
            6,
            (s) => {
                s.pets[0].n = 4
            },
            { defer: true, fork: (s) => ({ ...s }) },
        )
        db.flushPending()
        assert.equal(db.load(id).state.pets[0].n, 4)
        db.transact(id, 7, (s) => {
            s.pets = []
            delete s.worldObjects
        })
        assert.equal(sections().length, 0)
        assert.deepEqual(JSON.parse(row().state).pets, [])
    } finally {
        db.close()
    }
})
