import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { committedPlayer } from './helpers/committed-player.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base)
const text = (value) => Buffer.from(String(value)).toString('base64')

function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writer-every-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const player = (name) => {
        const session = { token: name.padEnd(48, '0') }
        let seq = 1
        const send = (request, value = {}, owner = () => true) => {
            const entry = protocol.byName.get('CSProto' + request)
            return game.dispatch(
                session,
                { id: entry.id, seq: seq++, payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0) },
                session.entered ? owner : undefined,
            )
        }
        send('Login', { open_id: name })
        store.setOnline(session.id, true, session.token)
        send('EnterGame', { open_id: name })
        return {
            session,
            send,
            give: (id, count, owner) =>
                send('GMCommand', { command: text('give'), args: [3, id, count].map(text) }, owner),
            count: (id) =>
                store
                    .load(session.id)
                    .state.player.sbag_infos.items.filter((row) => row.itemid === id)
                    .reduce((n, row) => n + row.itemnum, 0),
            saved: () => committedPlayer(store, session.id),
        }
    }
    return { store, game, player }
}
const item = tables.get('common_item').find((row) => row.id > 0 && row.maxLimit !== 1 && row.type).id

test('an ordinary command replies only after the writer has saved it', async (t) => {
    const { store, player } = open(t),
        a = player('a'),
        revision = a.saved().revision,
        had = a.count(item)
    const statements = []
    t.mock.method(
        store.db,
        'transaction',
        new Proxy(store.db.transaction, {
            apply(target, self, args) {
                statements.push(1)
                return Reflect.apply(target, self, args)
            },
        }),
    )
    const reply = a.give(item, 3)
    assert.equal(typeof reply.then, 'function')
    assert(store.waitingForCommit(a.session.id))
    const packets = await reply
    assert(packets.length)
    assert.equal(store.activeFlush, undefined)
    assert.equal(a.saved().revision, revision + 1)
    assert.equal(a.count(item), had + 3)
    const items = (row) => row.persisted.player.sbag_infos.items.filter((entry) => entry.itemid === item)
    assert.equal(
        items(a.saved()).reduce((n, row) => n + row.itemnum, 0),
        had + 3,
    )
})

test('a failed save fails the request, leaves no trace and can be retried', async (t) => {
    const { store, player } = open(t),
        a = player('a'),
        before = a.saved(),
        had = a.count(item)
    store.db.exec("CREATE TRIGGER disk_full BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    await assert.rejects(a.give(item, 5), /disk full/)
    assert.deepEqual(a.saved(), before)
    assert.equal(a.count(item), had)
    store.db.exec('DROP TRIGGER disk_full')
    await a.give(item, 5)
    assert.equal(a.count(item), had + 5)
})

test('commands sent while one is being saved run in order on its result', async (t) => {
    const { store, player } = open(t),
        a = player('a'),
        b = player('b'),
        had = a.count(item),
        other = b.count(item),
        done = []
    const replies = [1, 2, 3].map((n) => Promise.resolve(a.give(item, n)).then(() => done.push(n)))
    const peer = Promise.resolve(b.give(item, 7))
    await Promise.all([...replies, peer])
    assert.deepEqual(done, [1, 2, 3])
    assert.equal(a.count(item), had + 6)
    assert.equal(b.count(item), other + 7)
    assert.equal(store.activeFlush, undefined)
})

test('a transaction that writes SQL or another player still commits as one unit here', async (t) => {
    const { store, player } = open(t),
        a = player('a'),
        b = player('b'),
        options = { managedRows: true, commitOwner: () => true },
        id = a.session.id
    const both = store.transact(
        id,
        1,
        (state, { editPlayer }) => {
            state.world.weather = 41
            editPlayer(b.session.id).world.weather = 42
            return 'both'
        },
        options,
    )
    assert.equal(both, 'both')
    assert.equal(a.saved().persisted.world.weather, 41)
    assert.equal(b.saved().persisted.world.weather, 42)
    const sequence = store.transact(
        id,
        1,
        (state) => {
            state.world.weather = 43
            return store.nextSequence('writer-test')
        },
        options,
    )
    assert.equal(sequence, 1)
    assert.equal(a.saved().persisted.world.weather, 43)
    // Neither half survives a failure of the other.
    store.db.exec("CREATE TRIGGER refuse BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT, 'refused'); END")
    assert.throws(
        () =>
            store.transact(id, 1, (state) => ((state.world.weather = 44), store.nextSequence('writer-test')), options),
        /refused/,
    )
    store.db.exec('DROP TRIGGER refuse')
    assert.equal(store.db.prepare("SELECT value FROM sequences WHERE name='writer-test'").pluck().get(), 1)
    assert.equal(store.load(id).state.world.weather, 43)
})

test('offline, administrative and in-memory callers keep a synchronous result', async (t) => {
    const { store, player } = open(t),
        a = player('a'),
        change = (state) => ((state.world.weather = 45), 'done')
    assert.equal(store.transact(a.session.id, 1, change, { managedRows: true }), 'done')
    store.setOnline(a.session.id, false)
    assert.equal(store.transact(a.session.id, 1, change, { managedRows: true, commitOwner: () => true }), 'done')
    const memory = new Store(':memory:', { layoutVersion: 5 })
    memory.login('m', () => ({ world: {} }))
    memory.setOnline(1, true, 'x')
    assert.equal(memory.transact(1, 1, change, { managedRows: true, commitOwner: () => true }), 'done')
    memory.close()
})
