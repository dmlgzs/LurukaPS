// Independent, read-only verification. No login, Store constructor, repair or write.
import Database from 'better-sqlite3'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { CombatLayout } from '../src/combat-layout.js'
import { PlayerSections } from '../src/player-sections.js'
import { orderHash, sourceIdentity, sourceRecord, checkMigrationManifest } from './storage-preflight.mjs'
import { sharedProof, checkSharedProof } from './shared-storage.mjs'
function open(name) {
    const db = new Database(name, { readonly: true, fileMustExist: true })
    try {
        return readerFor(db)
    } catch (error) {
        db.close()
        throw error
    }
}
function readerFor(db) {
    db.pragma('query_only = ON')
    const version = db.pragma('user_version', { simple: true })
    assert([3, 4, 5].includes(version))
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const reader = version === 5 ? new CombatLayout(db) : version === 4 ? new PlayerSections(db) : null
    const players = db.prepare('SELECT account_id,revision,updated_at,state FROM players WHERE account_id=?')
    const accounts = db.prepare('SELECT id,open_id,created_at FROM accounts ORDER BY id').all()
    const ids = db.prepare('SELECT account_id FROM players ORDER BY account_id').pluck().all()
    function read(id, evidence) {
        const row = players.get(id),
            state = JSON.parse(row.state)
        if (!reader && state.__playerSections) throw Error('Unexpected v3 partition manifest')
        reader?.restore(id, row, state, false)
        if (evidence) evidence.push(sourceRecord(id, row.revision, state))
        if (version === 5)
            assert.equal(state.combat?.breakDamageElements, undefined, 'Persisted runtime history for account ' + id)
        else if (state.combat) delete state.combat.breakDamageElements
        return { revision: row.revision, updated: row.updated_at, state }
    }
    return { db, version, read, ids, accounts }
}
export function verifyStorage(src, dest) {
    const a = open(src)
    let b
    try {
        b = open(dest)
        assert.deepEqual(a.ids, b.ids)
        assert.deepEqual(a.accounts, b.accounts)
        const players = a.version !== 5 && b.version === 5 ? [] : undefined
        for (const id of a.ids) {
            const first = a.read(id, players),
                second = b.read(id)
            assert.deepEqual(first, second, 'Save mismatch for account ' + id)
            assert.equal(orderHash(first.state), orderHash(second.state), 'Save order mismatch for account ' + id)
        }
        if (players)
            checkMigrationManifest(b.db, {
                version: a.version,
                sourceId: sourceIdentity(a.version, a.accounts, players),
                players,
            })
        checkSharedProof(b.db, sharedProof(a.db))
        return { from: a.version, to: b.version, verified: a.ids.length }
    } finally {
        a.db.close()
        b?.db.close()
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [src, dest] = process.argv.slice(2)
    if (!src || !dest) throw Error('Usage: node scripts/verify-storage.mjs SOURCE COPY')
    console.log(verifyStorage(src, dest))
}
