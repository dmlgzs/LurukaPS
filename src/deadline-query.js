// Each owner invalidates before changing its deadline rows. Clearing on a
// rolled-back write is conservative; only an independent committed read can
// establish a new deadline. External database edits take effect after restart.
export function deadlineQuery(db, dueSql, nextSql) {
    const due = db.prepare(dueSql),
        next = db.prepare(nextSql).pluck()
    let deadline
    return {
        invalidate() {
            deadline = undefined
        },
        read(now) {
            if (db.open !== false && !db.inTransaction && deadline !== undefined && now < deadline) return null
            return due.all(now)
        },
        refresh() {
            deadline = undefined
            if (db.inTransaction) return
            const value = next.get()
            deadline = value === null ? Infinity : Number.isSafeInteger(value) && value >= 0 ? value : undefined
        },
    }
}
