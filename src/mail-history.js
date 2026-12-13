// A committed journal is immutable for the lifetime of its row group.
// Only use direct offsets after proving that versions start at one without
// gaps. Preserve the old selector for imported or mutable journals.
const denseJournals = new WeakMap()
export function deltaPage(history, since, max) {
    if (Object.isFrozen(history)) {
        let dense = denseJournals.get(history)
        if (dense === undefined) {
            dense = history.every((row, i) => row?.mailbox_version === String(i + 1))
            denseJournals.set(history, dense)
        }
        if (dense) {
            if (BigInt(since) >= BigInt(history.length)) return []
            return history.slice(Number(since), Number(since) + max)
        }
    }
    return history.filter((row) => BigInt(row.mailbox_version) > BigInt(since)).slice(0, max)
}

// Only the checked, dense SQL representation can skip parsing unrelated
// delta bodies. Each getter captures an immutable revision, not a database.
export function lazyMailHistory(rows, freeze) {
    let index = 0
    for (const [key, row] of rows) {
        if (key !== String(index) || row.ordinal !== index || row.version !== String(index + 1)) return
        index++
    }
    const history = []
    for (const row of rows.values()) {
        Object.defineProperty(history, row.ordinal, {
            enumerable: true,
            get() {
                if (!row.decoded) {
                    const value = JSON.parse(row.payload)
                    if (value.mailbox_version !== row.version) throw Error('Invalid stored mail version')
                    row.decoded = freeze(value)
                }
                return row.decoded
            },
        })
    }
    denseJournals.set(Object.freeze(history), true)
    return history
}
