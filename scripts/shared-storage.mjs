import { createHash } from 'node:crypto'

// Stream one row at a time, including full SQLite integers. Do not put
// account identifiers, chat text or command payloads in the report.
function fingerprint(stmt) {
    const hash = createHash('sha256')
    let count = 0
    const typed = (_, value) => (typeof value === 'bigint' ? { integer: String(value) } : value)
    hash.update(JSON.stringify(stmt.columns().map((c) => c.name)))
    for (const row of stmt.raw().safeIntegers().iterate()) {
        hash.update(JSON.stringify(row, typed))
        count++
    }
    return { count, sha256: hash.digest('hex') }
}
const fixed = new Set(['chat_messages', 'admin_operations', 'request_log', 'sequences', 'sqlite_sequence'])
export function sharedProof(db) {
    const proof = {}
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all()
    for (const name of tables) {
        if (!fixed.has(name) && !/^(team_v2|legacy_match)_[a-z0-9_]+$/.test(name)) continue
        const columns = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').pluck().all(name)
        const order = columns.length ? columns.map((key) => '"' + key.replaceAll('"', '""') + '"').join(',') : 'rowid'
        proof[name] = fingerprint(db.prepare('SELECT * FROM "' + name + '" ORDER BY ' + order))
    }
    const uid = db.prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name='public_uid'").get()
    proof.accounts = fingerprint(
        db.prepare(
            `SELECT id,open_id,created_at,${uid ? 'public_uid' : 'NULL AS public_uid'} FROM accounts ORDER BY id`,
        ),
    )
    const commits = tables.includes('receipts')
        ? "SELECT account_id,to_revision AS revision,batch_id FROM receipts WHERE domain='@commit' AND source_key='' ORDER BY account_id"
        : tables.includes('store_batch_head')
          ? 'SELECT account_id,revision,batch_id FROM store_batch_head ORDER BY account_id'
          : 'SELECT NULL AS account_id,NULL AS revision,NULL AS batch_id WHERE 0'
    proof.batchHeads = fingerprint(db.prepare(commits))
    return proof
}
export function checkSharedProof(db, expected) {
    const current = sharedProof(db)
    for (const [name, prior] of Object.entries(expected))
        if (current[name]?.sha256 !== prior.sha256 || current[name].count !== prior.count)
            throw Error('Shared storage mismatch: ' + name)
    for (const [name, row] of Object.entries(current))
        if (!Object.hasOwn(expected, name) && row.count) throw Error('Unexpected populated shared table: ' + name)
}
