const slot = Symbol('openingSettings')

// The panel's setting for one activity or gacha pool, or undefined when the
// tables and the local policies alone decide. Table adapters inherit the slot.
export const openingSetting = (tables, kind, id) => tables[slot]?.get(kind, id)

// Opening switches and times set in the panel. They are read on many requests,
// so they stay in memory and every change is written through. A start or end of
// zero keeps the default one.
export class OpeningSettings {
    #rows = { activity: new Map(), gacha: new Map() }
    constructor(db, tables) {
        this.db = db
        db.exec(`CREATE TABLE IF NOT EXISTS opening_settings (
            kind TEXT NOT NULL, id INTEGER NOT NULL, enabled INTEGER NOT NULL, starts_at INTEGER NOT NULL,
            ends_at INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(kind, id)
        ) WITHOUT ROWID`)
        for (const { kind, id, ...row } of db.prepare('SELECT * FROM opening_settings').all())
            this.#rows[kind]?.set(id, { ...row, enabled: !!row.enabled })
        this.write = db.prepare(`INSERT INTO opening_settings(kind,id,enabled,starts_at,ends_at,revision)
            VALUES (?,?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET enabled=excluded.enabled,
            starts_at=excluded.starts_at,ends_at=excluded.ends_at,revision=excluded.revision`)
        this.remove = db.prepare('DELETE FROM opening_settings WHERE kind=? AND id=?')
        tables[slot] = this
    }
    get(kind, id) {
        return this.#rows[kind].get(id)
    }
    // `row` null returns to the default. `also` commits with it, such as its audit row.
    save(kind, id, row, also) {
        this.db
            .transaction(() => {
                if (row) this.write.run(kind, id, row.enabled ? 1 : 0, row.starts_at, row.ends_at, row.revision)
                else this.remove.run(kind, id)
                also?.()
            })
            .immediate()
        if (row) this.#rows[kind].set(id, row)
        else this.#rows[kind].delete(id)
    }
    // The next second at which a setting opens or closes something, or null.
    nextChange(now) {
        let next = null
        for (const rows of Object.values(this.#rows))
            for (const row of rows.values()) {
                if (!row.enabled) continue
                // The last second still belongs to the window.
                for (const at of [row.starts_at, row.ends_at && row.ends_at + 1])
                    if (at > now && (next === null || at < next)) next = at
            }
        return next
    }
}
