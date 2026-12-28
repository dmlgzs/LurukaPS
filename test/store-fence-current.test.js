import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Store } from '../src/store.js'
import { base } from '../src/config.js'
export function tempFile(t) {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(base, 'data/store-p01-'))
    t.after(() => {
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
        fs.rmdirSync(dir)
    })
    return path.join(dir, 'account.sqlite')
}
test('server ownership and revision fences cover sync, forced, related edits and shutdown', async (t) => {
    const file = tempFile(t),
        store = new Store(file, { exclusive: true, flushIntervalMs: 60000 })
    const peer = new Database(file)
    try {
        assert.throws(() => new Store(file, { exclusive: true }), /already in use/)
        const a = store.login('a', () => ({ v: 0 })).id,
            b = store.login('b', () => ({ v: 1 })).id
        store.transact(a, 1, (s) => s.v++, { defer: true })
        const pending = store.pending.get(a)
        peer.prepare('UPDATE players SET state=?,revision=revision+1 WHERE account_id=?').run('{"v":99}', a)
        await assert.rejects(store.flushDeferred(), /revision mismatch/)
        assert.throws(
            () => store.transact(a, 2, (s) => s.v++, { defer: true, persistWhen: () => true }),
            /revision mismatch/,
        )
        assert.throws(
            () =>
                store.transact(b, 3, (s, tx) => {
                    s.v++
                    tx.editPlayer(a).v++
                }),
            /revision mismatch/,
        )
        assert.equal(store.load(b).state.v, 1)
        assert.throws(() => store.close(), /revision mismatch/)
        assert.equal(store.pending.get(a), pending)
        assert.equal(JSON.parse(store.playerById.get(a).state).v, 99)
    } finally {
        peer.close()
        store.pending.clear()
        store.close()
    }
    const next = new Store(file, { exclusive: true })
    next.close()
})
test('a committed worker batch must match every member and revision', async (t) => {
    const store = new Store(tempFile(t), { layoutVersion: 4 })
    try {
        const ids = ['a', 'b'].map((n) => store.login(n, () => ({ v: 1 })).id)
        for (const id of ids) store.transact(id, 5, (s) => s.v++, { defer: true })
        await store.flushDeferred()
        const rows = store.db.prepare('SELECT * FROM store_batch_head').all()
        assert.equal(rows.length, 2)
        assert.equal(rows[0].batch_id, rows[1].batch_id)
        assert.deepEqual(
            rows.map((r) => r.revision),
            [1, 1],
        )
    } finally {
        store.close()
    }
})
