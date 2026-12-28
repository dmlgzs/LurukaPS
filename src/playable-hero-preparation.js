import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'

// This is permission to resolve UUIDs already released by9136, not to start
// gameplay or restore a combat life. Cancellation revokes it independently
// of the run object, which the existing lifecycle removes on Cancel.
export function playableHeroPreparationScope(c) {
    return currentBulletSourceScope(c)
}
export function hasPlayableHeroPreparation(c, entry) {
    return sameBulletSourceScope(entry.hero_preparation_scope, currentBulletSourceScope(c))
}
export function revokePlayableHeroPreparation(tables, state, ids) {
    let updated
    for (const [key, entry] of Object.entries(state.playableEnemies ?? {})) {
        const [mapId, , playId] = key.split(':').map(Number)
        if (mapId !== state.world.map_id || entry.hero_preparation_scope === undefined) continue
        let owner = playId
        const seen = new Set()
        while (owner > 0 && !ids.has(owner) && !seen.has(owner)) {
            seen.add(owner)
            owner = tables.find('playable', owner)?.parentID ?? 0
        }
        if (!ids.has(owner)) continue
        updated ??= { ...state.playableEnemies }
        const next = { ...entry }
        delete next.hero_preparation_scope
        updated[key] = next
    }
    if (updated) state.playableEnemies = updated
}
