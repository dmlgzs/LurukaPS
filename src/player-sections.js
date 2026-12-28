import { isDeepStrictEqual } from 'node:util'
export function createLegacySections(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS player_sections(account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE, name TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(account_id,name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS store_batch_head(account_id INTEGER PRIMARY KEY REFERENCES players(account_id) ON DELETE CASCADE,revision INTEGER NOT NULL,batch_id TEXT NOT NULL);`)
}
// Only large, infrequently updated roots move out of the hot player row.
// Keep world, combat, public fields and ranking projections directly queryable.
const roots = new Set([
    'pets',
    'worldObjects',
    'petCatchPreviews',
    'storyWatches',
    'playableEnemies',
    'combatEnemyPresentations',
    'petHandbook',
    'home',
    'gacha',
    'mall',
])
const threshold = 64 * 1024
const marker = '__playerSections'

export function sectionWriter(db) {
    const remove = db.prepare(
        'DELETE FROM player_sections WHERE account_id=? AND name NOT IN (SELECT value FROM json_each(?))',
    )
    const put = db.prepare(`INSERT INTO player_sections(account_id,name,payload) VALUES(?,?,?)
 ON CONFLICT(account_id,name) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload`)
    return (id, sections) => {
        remove.run(id, JSON.stringify(Object.keys(sections)))
        for (const [key, json] of Object.entries(sections)) if (json !== null) put.run(id, key, json)
    }
}

export class PlayerSections {
    #borrowed = new WeakMap()
    constructor(db) {
        this.read = db.prepare('SELECT name,payload FROM player_sections WHERE account_id=?')
        this.write = sectionWriter(db)
    }
    restore(id, row, state, borrow) {
        const names = state[marker]
        if (names === undefined) return
        const sections = row.sections ?? Object.fromEntries(this.read.all(id).map((x) => [x.name, x.payload]))
        if (
            !Array.isArray(names) ||
            Object.keys(sections).length !== names.length ||
            new Set(names).size !== names.length
        )
            throw Error('Invalid player section manifest')
        for (const key of names) {
            if (
                typeof key !== 'string' ||
                !roots.has(key) ||
                !Object.hasOwn(sections, key) ||
                Object.hasOwn(state, key)
            )
                throw Error('Invalid player section: ' + key)
            const json = sections[key],
                value = JSON.parse(json)
            state[key] = value
            // Only Store.read and copy-on-write transaction bases may share these roots.
            // Mutable load() results and replacements always go through the encoder.
            if (borrow && value && typeof value === 'object')
                this.#borrowed.set(value, { id, key, json, revision: row.revision })
        }
        delete state[marker]
    }
    pack(id, state, revision) {
        const hot = { ...state },
            sections = {},
            changes = {}
        for (const key of roots) {
            const value = state[key]
            if (!value || typeof value !== 'object') continue
            const prior = this.#borrowed.get(value)
            // Even a shallow draft can change nested fields. Never infer clean data
            // from root identity alone.
            const same =
                prior &&
                prior.id === id &&
                prior.key === key &&
                prior.revision === revision &&
                isDeepStrictEqual(value, JSON.parse(prior.json))
            const json = same ? prior.json : JSON.stringify(value)
            if (json.length < threshold) continue
            delete hot[key]
            sections[key] = json
            changes[key] = same ? null : json
        }
        if (Object.keys(sections).length) hot[marker] = Object.keys(sections)
        return { json: JSON.stringify(hot), sections, changes }
    }
}
