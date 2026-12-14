import { CombatLayout } from '../../src/combat-layout.js'
import { PlayerSections } from '../../src/player-sections.js'
import { Store } from '../../src/store.js'

// Test fixtures only. Leave automatic selection and existing v4 cases intact.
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
