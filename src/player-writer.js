// Caller owns the transaction and publishes only after COMMIT.
// The same revision guard and audit order apply on either SQLite connection.
export function playerWriter(db, writeSections) {
    const savePlayer = db.prepare(
        'UPDATE players SET state=?,revision=revision+1,updated_at=? WHERE account_id=? AND revision=?',
    )
    const log = db.prepare('INSERT INTO request_log(account_id,message_id,status,created_at) VALUES(?,?,?,?)')
    function save(id, revision, snap) {
        if (!db.inTransaction) throw Error('Player save outside transaction')
        if (savePlayer.run(snap.json, Date.now(), id, revision).changes !== 1)
            throw Error('Player revision mismatch: ' + id)
        writeSections(id, snap.changes)
    }
    function audit(id, logs, messageId) {
        for (const entry of logs ?? []) log.run(id, entry.messageId, 'ok', entry.createdAt)
        if (messageId !== undefined) log.run(id, messageId, 'ok', Date.now())
    }
    return { savePlayer, log, save, audit }
}

const members = (rows) => JSON.stringify(rows.map(({ id, revision }) => [id, revision + 1]))
export function batchWriter(db, writeSections, current) {
    const { save, audit } = playerWriter(db, writeSections)
    const receipt = db.prepare(
        current
            ? `INSERT INTO receipts(account_id,domain,source_key,ordinal,payload,from_revision,to_revision,batch_id)
 VALUES(?,'@commit','',0,?,?,?,?) ON CONFLICT(account_id,domain,source_key)
 DO UPDATE SET payload=excluded.payload,from_revision=excluded.from_revision,to_revision=excluded.to_revision,batch_id=excluded.batch_id`
            : 'INSERT INTO store_batch_head(account_id,revision,batch_id) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,batch_id=excluded.batch_id',
    )
    return db.transaction((rows, batchId) => {
        const ordered = rows.length > 1 ? rows.slice().sort((a, b) => a.id - b.id) : rows
        for (const row of ordered) save(row.id, row.revision, row)
        for (const { id, logs } of rows) audit(id, logs)
        for (const row of ordered) {
            const { id, revision } = row
            if (current) receipt.run(id, row === ordered[0] ? members(ordered) : '{}', revision, revision + 1, batchId)
            else receipt.run(id, revision + 1, batchId)
        }
    }).immediate
}
export function batchCommitted(db, rows, batchId, current) {
    const ordered = rows.slice().sort((a, b) => a.id - b.id)
    if (!ordered.length) return false
    const statement = db.prepare(
        current
            ? "SELECT h.payload FROM receipts h JOIN players p USING(account_id) WHERE h.account_id=? AND h.domain='@commit' AND h.source_key='' AND h.batch_id=? AND h.from_revision=? AND h.to_revision=p.revision AND p.revision=?"
            : 'SELECT 1 FROM store_batch_head h JOIN players p USING(account_id) WHERE h.account_id=? AND h.batch_id=? AND h.revision=? AND p.revision=h.revision',
    )
    return ordered.every(({ id, revision }, i) => {
        if (!current) return !!statement.get(id, batchId, revision + 1)
        const row = statement.get(id, batchId, revision, revision + 1)
        return row && (i !== 0 || row.payload === members(ordered))
    })
}
