import { CombatLayout } from '../src/combat-layout.js'
import { PlayerSections } from '../src/player-sections.js'

// Verify durable state independently of pending drafts and the live index.
export function storedPlayer(store, id) {
    const row = store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(id)
    const state = JSON.parse(row.state)
    const Layout = store.layoutVersion === 5 ? CombatLayout : PlayerSections
    new Layout(store.db).restore(id, row, state, false)
    return state
}
