// Caller owns the transaction and publishes only after COMMIT.
// The same revision guard and audit order apply on either SQLite connection.
import { createHash } from 'node:crypto'
export function playerWriter(db, writeSections, checkRevision) {
    const savePlayer = db.prepare(
        'UPDATE players SET state=?,revision=revision+1,updated_at=? WHERE account_id=? AND revision=?',
    )
    const log = db.prepare('INSERT INTO request_log(account_id,message_id,status,created_at) VALUES(?,?,?,?)')
    function save(id, revision, snap) {
        if (!db.inTransaction) throw Error('Player save outside transaction')
        if (writeSections.save) {
            if (writeSections.save(id, revision, snap)) return
        } else if (savePlayer.run(snap.json, Date.now(), id, revision).changes === 1) {
            writeSections(id, snap.changes, revision + 1)
            return
        }
        checkRevision?.(id, revision)
        throw Error('Player revision mismatch: ' + id)
    }
    function audit(id, logs, messageId) {
        for (const entry of logs ?? []) log.run(id, entry.messageId, 'ok', entry.createdAt)
        if (messageId !== undefined) log.run(id, messageId, 'ok', Date.now())
    }
    return { savePlayer, log, save, audit }
}

function members(ordered, rows) {
    const ids = ordered.map(({ id, revision }) => [id, revision + 1])
    if (rows.length === 1) return JSON.stringify(ids)
    // The order of audit rows is significant. Only hash the data sent to the
    // worker, never cache indexes, journal references or main-thread tokens.
    const digest = createHash('sha256')
    for (const { id, revision, json, changes, logs } of rows)
        digest.update(JSON.stringify([id, revision, json, changes, logs]))
    return JSON.stringify({ ids, sha256: digest.digest('hex') })
}
// The final audit row is mandatory for scene commits. Keep the receipt
// on that append, away from potentially large player overflow pages.
const sceneReceipt = (revision, batchId) => revision + ':' + batchId
export function batchWriter(db, writeSections, current) {
    const { save, audit } = playerWriter(db, writeSections)
    let sceneLog
    const receipt = db.prepare(
        current
            ? `INSERT INTO receipts(account_id,domain,source_key,ordinal,payload,from_revision,to_revision,batch_id)
 VALUES(?,'@commit','',0,?,?,?,?) ON CONFLICT(account_id,domain,source_key)
 DO UPDATE SET payload=excluded.payload,from_revision=excluded.from_revision,to_revision=excluded.to_revision,batch_id=excluded.batch_id`
            : 'INSERT INTO store_batch_head(account_id,revision,batch_id) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,batch_id=excluded.batch_id',
    )
    let member
    const commit = db.transaction((rows, ordered, batchId, manifest) => {
        for (member of ordered) save(member.id, member.revision, member)
        if (manifest === undefined) {
            member = rows[0]
            const { id, revision, logs } = member
            const last = logs.at(-1)
            if (logs.length > 1) audit(id, logs.slice(0, -1))
            sceneLog ??= db.prepare(
                "INSERT INTO request_log(account_id,message_id,status,created_at,scene_commit) VALUES(?,?,'ok',?,?)",
            )
            sceneLog.run(id, last.messageId, last.createdAt, sceneReceipt(revision, batchId))
        } else {
            for (member of rows) audit(member.id, member.logs)
            for (const row of ordered) {
                member = row
                const { id, revision } = row
                if (current) receipt.run(id, row === ordered[0] ? manifest : '{}', revision, revision + 1, batchId)
                else receipt.run(id, revision + 1, batchId)
            }
        }
        // A COMMIT error belongs to the whole batch.
        member = undefined
    }).immediate
    return (rows, batchId, direct) => {
        const ordered = rows.length > 1 ? rows.slice().sort((a, b) => a.id - b.id) : rows
        try {
            if (direct) {
                if (!current || rows.length !== 1 || rows[0].id !== direct) throw Error('Invalid scene commit')
                commit(rows, ordered, batchId)
            } else commit(rows, ordered, batchId, current ? members(ordered, rows) : null)
        } catch (error) {
            // Never split a transaction. Only identify a failing statement
            // after SQLite has rolled back the complete deferred batch.
            if (current && member && !db.inTransaction && error.code?.startsWith('SQLITE_CONSTRAINT'))
                error.failedMember = rows.indexOf(member)
            throw error
        } finally {
            member = undefined
        }
    }
}
export function batchCommitted(db, rows, batchId, current, direct) {
    if (direct) {
        if (!current || rows.length !== 1 || rows[0].id !== direct) return false
        const { revision } = rows[0]
        return !!db
            .prepare(
                `SELECT 1 FROM players p WHERE account_id=? AND revision=? AND
                (SELECT scene_commit FROM request_log WHERE account_id=p.account_id AND scene_commit IS NOT NULL ORDER BY id DESC LIMIT 1)=?`,
            )
            .get(direct, revision + 1, sceneReceipt(revision, batchId))
    }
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
        return row && row.payload === (i === 0 ? members(ordered, rows) : '{}')
    })
}
