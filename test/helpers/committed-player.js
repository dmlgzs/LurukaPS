import { CombatLayout } from '../../src/combat-layout.js'
import { PlayerSections } from '../../src/player-sections.js'
import { Store } from '../../src/store.js'

// Fixtures use the server's layout. LURUKAPS_TEST_LAYOUT=4 runs them on the old one.
export function fixtureStore(file) {
    const layout = process.env.LURUKAPS_TEST_LAYOUT
    return new Store(file, layout ? { layoutVersion: Number(layout) } : undefined)
}

// Deliberately bypass the live Store, all revision caches and pending drafts.
export function committedPlayer(store, id) {
    const row = store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(id)
    const persisted = JSON.parse(row.state)
    const reader = store.layoutVersion === 5 ? new CombatLayout(store.db) : new PlayerSections(store.db)
    reader.restore(id, row, persisted, false)
    return { ...row, persisted }
}

// The saved row with its whole state as JSON, whichever layout stores it. Takes
// a store or a plain connection, so another reader of the file can use it too.
export function savedRow(source, id) {
    const db = source.db ?? source,
        row = db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(id)
    if (!row) return row
    const layoutVersion = db.pragma('user_version', { simple: true }) === 5 ? 5 : 4
    return { state: JSON.stringify(committedPlayer({ db, layoutVersion }, id).persisted), revision: row.revision }
}
