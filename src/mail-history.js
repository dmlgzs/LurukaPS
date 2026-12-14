// A committed journal is immutable for the lifetime of its row group.
// Only use direct offsets after proving that versions start at one without
// gaps. Preserve the old selector for imported or mutable journals.
const denseJournals = new WeakMap()
const sqlPages = new WeakMap()
export function deltaPage(history, since, max) {
    if (Object.isFrozen(history)) {
        let dense = denseJournals.get(history)
        if (dense === undefined) {
            dense = history.every((row, i) => row?.mailbox_version === String(i + 1))
            denseJournals.set(history, dense)
        }
        if (dense) {
            if (BigInt(since) >= BigInt(history.length)) return []
            const start = Number(since),
                count = Math.min(max, history.length - start)
            const read = sqlPages.get(history)
            if (read) return read(start, count) ?? history.slice(start, start + count)
            return history.slice(start, start + count)
        }
    }
    return history.filter((row) => BigInt(row.mailbox_version) > BigInt(since)).slice(0, max)
}

// Only the checked, dense SQL representation can skip parsing unrelated
// delta bodies. A general array access opens the whole revision in one read.
export function lazyMailHistory(rows, freeze, source) {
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
                    source?.open?.()
                    const value = JSON.parse(row.payload)
                    if (value.mailbox_version !== row.version) throw Error('Invalid stored mail version')
                    row.decoded = freeze(value)
                }
                return row.decoded
            },
        })
    }
    denseJournals.set(Object.freeze(history), true)
    if (source) sqlPages.set(history, (start, count) => source.page?.(start, count))
    return history
}

// The validated dense positions support an indexed range seek, not OFFSET.
export function historyBodyReader(db, namespace) {
    const sql = `SELECT source_key, payload FROM player_extensions INDEXED BY mail_history_page
        WHERE account_id=? AND namespace='${namespace}' AND (SELECT revision FROM players WHERE account_id=?)=?`
    const all = db.prepare(sql).raw()
    const page = db.prepare(sql + ' AND ordinal>=? AND ordinal<? ORDER BY ordinal').raw()
    return (id, revision, rows) => {
        const source = {
            revision,
            open() {
                const data = all.all(id, id, source.revision)
                if (data.length !== rows.size || data.some(([k]) => !rows.has(k))) throw Error('Stale mailbox history')
                for (const [key, payload] of data) {
                    const row = rows.get(key)
                    row.payload = payload
                    row.chars = payload.length + key.length + 128
                }
                source.open = source.page = undefined
            },
            page(start, count) {
                const data = page.all(id, id, source.revision, start, start + count)
                if (data.length !== count) throw Error('Stale mailbox history')
                return data.map(([key, payload], i) => {
                    const row = JSON.parse(payload)
                    if (key !== String(start + i) || row.mailbox_version !== String(start + i + 1))
                        throw Error('Invalid stored mail version')
                    return row
                })
            },
        }
        return source
    }
}
