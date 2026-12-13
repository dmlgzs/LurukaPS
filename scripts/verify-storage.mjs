// Independent, read-only verification. No login, Store constructor, repair or write.
import Database from 'better-sqlite3'
import assert from 'node:assert/strict'
import { CombatLayout } from '../src/combat-layout.js'
import { PlayerSections } from '../src/player-sections.js'
function open(name) {
    const db = new Database(name, { readonly: true, fileMustExist: true })
    db.pragma('query_only = ON')
    const version = db.pragma('user_version', { simple: true })
    assert([3, 4, 5].includes(version))
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const reader = version === 5 ? new CombatLayout(db) : version === 4 ? new PlayerSections(db) : null
    const players = db.prepare('SELECT account_id,revision,updated_at,state FROM players WHERE account_id=?')
    const accounts = db.prepare('SELECT id,open_id,created_at FROM accounts ORDER BY id').all()
    const ids = db.prepare('SELECT account_id FROM players ORDER BY account_id').pluck().all()
    function read(id) {
        const row = players.get(id),
            state = JSON.parse(row.state)
        if (!reader && state.__playerSections) throw Error('Unexpected v3 partition manifest')
        reader?.restore(id, row, state, false)
        if (state.combat) delete state.combat.breakDamageElements
        return { revision: row.revision, updated: row.updated_at, state }
    }
    return { db, version, read, ids, accounts }
}
const [src, dest] = process.argv.slice(2)
if (!src || !dest) throw Error('Usage: node scripts/verify-storage.mjs SOURCE COPY')
const a = open(src),
    b = open(dest)
try {
    assert.deepEqual(a.ids, b.ids)
    assert.deepEqual(a.accounts, b.accounts)
    for (const id of a.ids) {
        const first = a.read(id),
            second = b.read(id)
        assert.deepEqual(first, second, 'Save mismatch for account ' + id)
        for (const key of ['serverBreakHurtReceipts', 'elements', 'bullets']) {
            assert.deepEqual(
                Object.keys(first.state.combat?.[key] ?? {}),
                Object.keys(second.state.combat?.[key] ?? {}),
            )
        }
        assert.deepEqual(
            Object.keys(first.state.combat?.hurt_receipts?.receipt?.recent ?? {}),
            Object.keys(second.state.combat?.hurt_receipts?.receipt?.recent ?? {}),
        )
    }
    const sequences = 'SELECT * FROM sequences ORDER BY name'
    if (a.db.prepare("SELECT 1 FROM sqlite_master WHERE name='sequences'").get())
        assert.deepEqual(a.db.prepare(sequences).all(), b.db.prepare(sequences).all())
    console.log({ from: a.version, to: b.version, verified: a.ids.length })
} finally {
    a.db.close()
    b.db.close()
}
