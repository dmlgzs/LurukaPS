import { changeWriter } from './combat-layout.js'
import { sectionWriter } from './player-sections.js'
import { batchWriter } from './player-writer.js'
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
    db.pragma('synchronous = FULL')
    const current = db.pragma('user_version', { simple: true }) === 5
    const writeSections = current ? changeWriter(db) : sectionWriter(db)
    return batchWriter(db, writeSections, current)
}
parentPort.on('message', ({ rows, status, seq, batchId, direct, shutdown }) => {
    const started = performance.now()
    let error,
        success = false
    try {
        if (shutdown) close()
        else {
            write ??= open()
            write(rows, batchId, direct)
        }
        success = true
    } catch (e) {
        error = e.message
        if (e.failedMember >= 0 && status.length > 1) Atomics.store(status, 1, e.failedMember + 1)
        close()
    } finally {
        // Microseconds, for the slow request log. Written before the result is published.
        if (status.length > 2) Atomics.store(status, 2, Math.min((performance.now() - started) * 1000, 0x7fffffff))
        Atomics.store(status, 0, success ? 1 : -1)
        Atomics.notify(status, 0)
        if (!shutdown) parentPort.postMessage({ seq, error })
    }
})
