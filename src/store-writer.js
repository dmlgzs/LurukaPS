import { sectionWriter } from './player-sections.js'
import Database from 'better-sqlite3'
import { parentPort, workerData } from 'node:worker_threads'

// The main connection can still perform critical transactions. A timer batch
// owns its own connection only during the write, including on Windows shutdown.
parentPort.on('message', ({ rows, status, seq }) => {
    let db,
        error,
        committed = false
    try {
        db = new Database(workerData, { fileMustExist: true, timeout: 5000 })
        db.pragma('foreign_keys = ON')
        const writeSections = sectionWriter(db)
        const save = db.prepare(
            'UPDATE players SET state=?,revision=revision+1,updated_at=? WHERE account_id=? AND revision=?',
        )
        const log = db.prepare('INSERT INTO request_log(account_id,message_id,status,created_at) VALUES(?,?,?,?)')
        db.transaction(() => {
            for (const { id, json, revision, logs, changes } of rows) {
                if (save.run(json, Date.now(), id, revision).changes !== 1)
                    throw Error('Deferred player revision mismatch: ' + id)
                writeSections(id, changes)
                for (const entry of logs) log.run(id, entry.messageId, 'ok', entry.createdAt)
            }
        }).immediate()
        committed = true
    } catch (e) {
        error = e.message
    } finally {
        try {
            db?.close()
        } finally {
            Atomics.store(status, 0, committed ? 1 : -1)
            Atomics.notify(status, 0)
            parentPort.postMessage({ seq, error })
        }
    }
})
