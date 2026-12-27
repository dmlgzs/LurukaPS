import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { requestStateWrite } from './request-writes.js'

// TransformOutKiBo removes the temporary actor's sync data. A scene change
// may still share the outgoing battle dictionaries with the previous state.
export function retirePlayerTransform(state) {
    const old = state.world.transform
    if (!old) return
    delete state.world.transform
    requestStateWrite(state, 'world.transform')
    const battle = readDraftBranch(state, 'combat')
    if (!battle || !old.guid) return
    for (const key of ['skills', 'entities']) {
        const rows = readDraftField(battle, key)
        if (!rows?.[old.guid]) continue
        const next = { ...rows }
        delete next[old.guid]
        state.combat[key] = next
        requestStateWrite(state, 'combat.' + key)
    }
}
