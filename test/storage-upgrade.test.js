import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Store } from '../src/store.js'
import { verifyStorage } from '../scripts/verify-storage.mjs'

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-v5-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return path.join(dir, 'player.sqlite')
}

test('server excludes both legacy and current lock owners in either startup order', async (t) => {
    const file = fixture(t)
    const paths = [file + '.lock', file + '.owner.sqlite']
    const store = await Store.openServer(file)
    try {
        for (const name of paths) {
            const db = new Database(name, { timeout: 0, fileMustExist: true })
            try {
                assert.throws(() => db.exec('BEGIN EXCLUSIVE'), { code: 'SQLITE_BUSY' })
            } finally {
                db.close()
            }
        }
    } finally {
        await store.closeAsync()
    }
    for (const name of paths) {
        const db = new Database(name, { timeout: 0 })
        try {
            db.exec('BEGIN EXCLUSIVE')
            await assert.rejects(Store.openServer(file), /already in use/)
        } finally {
            db.close()
        }
    }
    const reopened = new Store(file, { exclusive: true })
    reopened.close()
})

test('server creates v5, holds ownership and rejects newer layouts without rewriting them', async (t) => {
    const file = fixture(t)
    const store = await Store.openServer(file)
    try {
        assert.equal(store.layoutVersion, 5)
        await assert.rejects(Store.openServer(file), /already in use/)
    } finally {
        await store.closeAsync()
    }
    const db = new Database(file)
    db.pragma('user_version = 6')
    db.close()
    const original = fs.readFileSync(file)
    await assert.rejects(Store.openServer(file), /version 6/)
    assert.deepEqual(fs.readFileSync(file), original)
    assert(!fs.existsSync(path.join(path.dirname(file), 'backups')))
})

test('failed publication leaves v4 intact, restart retries and v5 never repeats migration', async (t) => {
    const file = fixture(t)
    const legacy = new Store(file, { layoutVersion: 4 })
    legacy.login('migration', () => ({ player: { basic_info: { id: 1 } }, world: { map_id: 100 }, tasks: [] }))
    legacy.close()
    const original = fs.readFileSync(file)
    const dir = path.join(path.dirname(file), 'backups')
    const rename = fs.renameSync
    const fault = t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === file) throw Error('simulated publication failure')
        return rename(from, to)
    })
    try {
        const first = Store.openServer(file)
        await assert.rejects(Store.openServer(file), /already in use/)
        await assert.rejects(first, /simulated publication failure/)
    } finally {
        fault.mock.restore()
    }
    assert.deepEqual(fs.readFileSync(file), original)
    const [backup] = fs.readdirSync(dir)
    assert.match(backup, /^player-v4-.*\.sqlite$/)
    for (let i = 0; i < 2; i++) {
        const store = await Store.openServer(file)
        try {
            assert.equal(store.layoutVersion, 5)
            assert.equal(store.load(1).state.world.map_id, 100)
        } finally {
            await store.closeAsync()
        }
        assert.equal(fs.readdirSync(dir).length, 2)
    }
    assert.deepEqual(verifyStorage(path.join(dir, backup), file), { from: 4, to: 5, verified: 1 })
})
