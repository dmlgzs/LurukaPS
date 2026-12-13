import { changeWriter } from './combat-layout.js'
import { sectionWriter } from './player-sections.js'
import Database from 'better-sqlite3'
import { parentPort, workerData } from 'node:worker_threads'

// Reuse a single connection, never an open transaction. A failed batch
// invalidates the prepared statements before any retry.
let db, write
function close() {
    write = undefined
    db?.close()
    db = undefined
}
function open() {
    db = new Database(workerData, { fileMustExist: true, timeout: 5000 })
    db.pragma('foreign_keys = ON')
    const current = db.pragma('user_version', { simple: true }) === 5
    const writeSections = current ? changeWriter(db) : sectionWriter(db)
    const save = db.prepare(
        'UPDATE players SET state=?,revision=revision+1,updated_at=? WHERE account_id=? AND revision=?',
    )
    const receipt = db.prepare(
        current
            ? `INSERT INTO receipts(account_id,domain,source_key,ordinal,payload,from_revision,to_revision,batch_id)
            VALUES(?,'@commit','',0,'{}',?,?,?)
            ON CONFLICT(account_id,domain,source_key) DO UPDATE SET from_revision=excluded.from_revision,to_revision=excluded.to_revision,batch_id=excluded.batch_id`
            : 'INSERT INTO store_batch_head(account_id,revision,batch_id) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,batch_id=excluded.batch_id',
    )
    const log = db.prepare('INSERT INTO request_log(account_id,message_id,status,created_at) VALUES(?,?,?,?)')
    return db.transaction((rows, batchId) => {
        for (const { id, json, revision, logs, changes } of rows) {
            if (save.run(json, Date.now(), id, revision).changes !== 1)
                throw Error('Deferred player revision mismatch: ' + id)
            writeSections(id, changes)
            if (current) receipt.run(id, revision, revision + 1, batchId)
            else receipt.run(id, revision + 1, batchId)
            for (const entry of logs) log.run(id, entry.messageId, 'ok', entry.createdAt)
        }
    }).immediate
}
parentPort.on('message', ({ rows, status, seq, batchId, shutdown }) => {
    let error,
        success = false
    try {
        if (shutdown) close()
        else {
            write ??= open()
            write(rows, batchId)
        }
        success = true
    } catch (e) {
        error = e.message
        close()
    } finally {
        Atomics.store(status, 0, success ? 1 : -1)
        Atomics.notify(status, 0)
        if (!shutdown) parentPort.postMessage({ seq, error })
    }
})
