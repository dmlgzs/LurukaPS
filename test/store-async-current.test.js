import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { base } from '../src/config.js'
import { Store } from '../src/store.js'
import { savedRow } from './helpers/committed-player.js'

const deferred = { defer: true, logDeferred: true }
function fixture(t, flushIntervalMs = 60000) {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(base, 'data/flush-worker-'))
    const file = path.join(dir, 'test.sqlite')
    const store = new Store(file, { flushIntervalMs })
    t.after(() => {
        if (store.db.open) store.close()
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
        fs.rmdirSync(dir)
    })
    const create = (name) => store.login(name, () => ({ n: 0, legacy: { id: '100000000000000001' } })).id
    const a = create('one'),
        b = create('two')
    const put = (id, op, options = deferred) => store.transact(id, op, (s) => ++s.n, options)
    const disk = (id) => JSON.parse(savedRow(store, id).state).n
    const log = () =>
        store.db
            .prepare('SELECT message_id FROM request_log ORDER BY rowid')
            .all()
            .map((r) => r.message_id)
    return { store, file, a, b, put, disk, log }
}
test('timer snapshots preserve later drafts, revisions, read tokens and log order', async (t) => {
    const { store, a, b, put, disk, log } = fixture(t)
    const owner = {}
    const read = () => store.read(a, (s) => s.n, { cacheKey: owner })
    assert.equal(read(), 0)
    put(a, 10)
    put(b, 11)
    const first = store.flushDeferred()
    assert.equal(store.flushDeferred(), first)
    put(a, 12)
    assert.equal(read(), 2)
    await first
    assert.equal(disk(a), 1)
    assert.equal(disk(b), 1)
    assert.equal(store.pending.get(a).revision, 1)
    assert.equal(read(), 2)
    assert.deepEqual(log(), [10, 11])
    await store.flushDeferred()
    assert.equal(disk(a), 2)
    assert.equal(store.playerById.get(a).revision, 2)
    assert.deepEqual(log(), [10, 11, 12])
    const get = store.playerById.get
    store.playerById.get = () => {
        throw Error('unexpected database read')
    }
    assert.equal(read(), 2)
    put(a, 13)
    store.playerById.get = get
    assert.equal(store.pending.get(a).revision, 2)
})
test('background failure rolls back the batch and preserves newer work for retry', async (t) => {
    const { store, a, b, put, disk, log } = fixture(t)
    store.db.exec(
        "CREATE TRIGGER abort_log BEFORE INSERT ON request_log WHEN NEW.message_id=21 BEGIN SELECT RAISE(ABORT,'failed batch'); END",
    )
    put(a, 20)
    put(b, 21)
    const first = store.flushDeferred()
    put(a, 22)
    await assert.rejects(first, /failed batch/)
    assert.deepEqual([disk(a), disk(b), store.load(a).state.n], [0, 0, 2])
    assert.deepEqual(log(), [])
    store.db.exec('DROP TRIGGER abort_log')
    // The account that broke the batch is retried on its own.
    while (store.pending.size) await store.flushDeferred()
    assert.deepEqual([disk(a), disk(b)], [2, 1])
    assert.deepEqual(log(), [20, 22, 21])
})
test('forced and multi-player transactions wait for the snapshot, failed edits roll back', async (t) => {
    const { store, a, b, put, disk, log } = fixture(t)
    put(a, 30)
    const first = store.flushDeferred()
    put(a, 31, { defer: true, persistWhen: () => true })
    assert.equal(disk(a), 2)
    put(a, 32)
    assert.equal(store.pending.get(a).revision, 2)
    put(b, 33)
    const second = store.flushDeferred()
    put(a, 34)
    assert.throws(
        () =>
            store.transact(a, 35, (s, tx) => {
                s.n++
                tx.editPlayer(b).n++
                throw Error('cancel')
            }),
        /cancel/,
    )
    assert.deepEqual([disk(a), disk(b), store.load(a).state.n], [3, 1, 4])
    store.transact(a, 36, (s, tx) => {
        s.n++
        tx.editPlayer(b).n++
    })
    await Promise.all([first, second])
    assert.deepEqual([disk(a), disk(b)], [5, 2])
    assert.deepEqual(log(), [30, 31, 32, 33, 34, 36, 36])
})
test('shutdown drains an outstanding snapshot followed by the newest draft', async (t) => {
    const { store, a, file, put } = fixture(t)
    put(a, 40)
    const saved = store.flushDeferred()
    put(a, 41)
    store.close()
    await saved
    const reopened = new Store(file)
    try {
        assert.deepEqual(reopened.load(a), { state: { n: 2, legacy: { id: '100000000000000001' } }, revision: 2 })
        assert.equal(reopened.db.prepare('SELECT count(*) AS n FROM request_log').get().n, 2)
    } finally {
        reopened.close()
    }
})

test('file timer runs off-thread and orders request failures after earlier successful logs', async (t) => {
    const { store, a, put, disk, log } = fixture(t, 1000)
    const timer = store.flushTimer
    const start = store.flushDeferred.bind(store)
    const fired = Promise.withResolvers()
    store.flushDeferred = () => {
        const result = start()
        fired.resolve(result)
        return result
    }
    put(a, 50)

    timer.refresh()
    timer.ref()
    await fired.promise
    assert.equal(disk(a), 1)
    put(a, 51)
    const written = start()
    store.recordFailure(a, 52, 'error:test', Date.now())
    await written
    assert.deepEqual(log(), [50, 51, 52])
})
