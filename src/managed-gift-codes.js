import { createHash } from 'node:crypto'

const sequence = (id) => 'gift-code:' + id

// Gift codes managed from the panel. They have the same shape as the codes in
// configs/gift-codes.json, plus `enabled` and the panel's edit revision. Every
// redemption looks one up, so they stay in memory and each change is written
// through; it applies to the next redemption without a restart.
export class ManagedGiftCodes {
    #rows
    constructor(db) {
        this.db = db
        db.exec(`CREATE TABLE IF NOT EXISTS gift_codes (
            id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, revision INTEGER NOT NULL,
            created_at INTEGER NOT NULL, definition TEXT NOT NULL CHECK(json_valid(definition))
        )`)
        this.#rows = new Map(
            db
                .prepare('SELECT * FROM gift_codes ORDER BY rowid')
                .all()
                .map((row) => [
                    row.code,
                    this.#row({ ...row, enabled: !!row.enabled, definition: JSON.parse(row.definition) }),
                ]),
        )
        this.write = db.prepare(`INSERT INTO gift_codes(id,code,enabled,revision,created_at,definition)
            VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
            enabled=excluded.enabled,revision=excluded.revision,definition=excluded.definition`)
        this.count = db.prepare('SELECT value FROM sequences WHERE name=?')
    }
    #row({ id, code, enabled, revision, created_at, definition }) {
        const code_hash = createHash('sha256').update(code).digest('hex')
        return { ...definition, id, code, code_hash, enabled, revision, created_at }
    }
    get(code) {
        return this.#rows.get(code)
    }
    find(id) {
        return this.list().find((row) => row.id === id)
    }
    // Redemptions so far. The counter is a store sequence, so it commits or rolls
    // back together with the redemption that raised it.
    redeemed(id) {
        return this.count.get(sequence(id))?.value ?? 0
    }
    countRedemption(id, store) {
        store.nextSequence(sequence(id))
    }
    list() {
        return [...this.#rows.values()]
    }
    // `also` commits together with the code, such as its audit row. The code text
    // and id never change: claims refer to the id, so a code is redeemed once per
    // account however often its rewards are edited.
    save(row, also) {
        const { id, code, enabled, revision, created_at } = row,
            { starts_at, ends_at, minimum_level, max_redemptions, mail, rewards } = row
        const definition = { starts_at, ends_at, minimum_level, max_redemptions, mail, rewards }
        this.db
            .transaction(() => {
                this.write.run(id, code, enabled ? 1 : 0, revision, created_at, JSON.stringify(definition))
                also?.()
            })
            .immediate()
        this.#rows.set(code, this.#row({ id, code, enabled, revision, created_at, definition }))
    }
}
