import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/store.js'
import { isNetworkPath, selectJournalMode } from '../src/journal-mode.js'

const seed = () => ({
    player: { basic_info: { id: 1 }, heros_info: { heros: [], battle_infos: [] } },
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    combat: { map_id: 100, runtimeEpoch: 4, entities: {}, bullets: {} },
})
function directory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-mode-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}
const quiet = { info() {}, warn() {} }

test('network locations and failed checks keep the rollback journal', () => {
    const windows = (full) => isNetworkPath('.', { platform: 'win32', realpath: () => full })
    assert.equal(windows('\\\\vmware-host\\Shared Folders\\data'), true)
    assert.equal(windows('\\\\?\\UNC\\server\\share'), true)
    assert.equal(windows('C:\\game\\data'), false)
    assert.equal(windows('\\\\?\\C:\\game\\data'), false)
    const linux = (type) => isNetworkPath('.', { platform: 'linux', realpath: (x) => x, statfs: () => ({ type }) })
    assert.equal(linux(0x65735546), true)
    assert.equal(linux(0x6969), true)
    assert.equal(linux(0xef53), false)
    const warnings = [],
        logger = { warn: (text) => warnings.push(text) }
    assert.equal(
        selectJournalMode('wal', 'x.sqlite', logger, () => false),
        'wal',
    )
    assert.equal(
        selectJournalMode('wal', 'x.sqlite', logger, () => true),
        'delete',
    )
    assert.equal(
        selectJournalMode('wal', 'x.sqlite', logger, () => {
            throw Error('denied')
        }),
        'delete',
    )
    assert.equal(warnings.length, 2)
    assert.equal(
        selectJournalMode('delete', 'x.sqlite', logger, () => assert.fail()),
        'delete',
    )
    assert.equal(
        selectJournalMode('wal', ':memory:', logger, () => assert.fail()),
        'delete',
    )
    assert.throws(() => new Store(':memory:', { journalMode: 'off' }), /journal mode/)
})

test('server storage commits durably through WAL and stops as one portable file', async (t) => {
    const file = path.join(directory(t), 'test.sqlite')
    const store = await Store.openServer(file, { journalMode: 'wal' }, quiet)
    try {
        assert.equal(store.db.pragma('journal_mode', { simple: true }), 'wal')
        assert.equal(store.db.pragma('synchronous', { simple: true }), 2)
        store.login('wal', seed)
        store.setOnline(1, true, 'wal')
        store.transact(1, 1, (s) => (s.world.area_id = 5))
        store.transact(1, 2, (s) => (s.world.area_id = 6), { defer: true })
        await store.flushDeferred()
        // A second connection, as used by an online backup, sees every commit.
        const reader = new Database(file, { readonly: true }),
            copy = file + '.backup'
        await reader.backup(copy)
        reader.close()
        const restored = new Store(copy)
        assert.equal(restored.load(1).state.world.area_id, 6)
        await restored.closeAsync()
    } finally {
        await store.closeAsync()
    }
    assert.deepEqual(
        ['-wal', '-shm', '-journal'].filter((suffix) => fs.existsSync(file + suffix)),
        [],
    )
    const db = new Database(file, { readonly: true })
    assert.equal(db.pragma('journal_mode', { simple: true }), 'delete')
    db.close()
})

test('an interrupted WAL server recovers its acknowledged commits', async (t) => {
    const dir = directory(t),
        file = path.join(dir, 'live.sqlite'),
        crashed = path.join(dir, 'crashed.sqlite'),
        store = await Store.openServer(file, { journalMode: 'wal' }, quiet)
    try {
        store.login('wal', seed)
        store.transact(1, 1, (s) => (s.world.area_id = 7))
        // The files a killed process leaves behind: main file plus unmerged log.
        fs.copyFileSync(file, crashed)
        fs.copyFileSync(file + '-wal', crashed + '-wal')
    } finally {
        await store.closeAsync()
    }
    const recovered = await Store.openServer(crashed, { journalMode: 'wal' }, quiet)
    assert.equal(recovered.load(1).state.world.area_id, 7)
    await recovered.closeAsync()
})
