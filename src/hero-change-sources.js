import { heroFavorAttributes } from './hero-favor-attributes.js'
// The request owns its player draft. Several draws or kills can change the
// roster together. Coalesce them without storing an observer flag in SQLite.
const changed = new WeakSet()
// Multiple grants in one command or award share the final 5008. Game also
// initializes any appended heroes that still have no battle record.
export function queueGrantedHeroes(c, rewards) {
    for (const item of rewards) {
        if (item.itemtype !== 1) continue
        const update = (c.heroGrowth ??= { owners: new Set(), attributesChanged: false })
        update.owners.add(item.guid)
        update.skipHeroProfile = false
    }
}
// Mail can run before journey and achievements. Consume their signals separately.
const favorLevels = new WeakMap()
export function markHeroFavorLevelChange(tables, state, actor, before, after) {
    let owners = favorLevels.get(state)
    if (!owners) favorLevels.set(state, (owners = new Set()))
    markPamiHeroChange(state)
    if (heroFavorAttributes(tables, actor.conf_id, before) === heroFavorAttributes(tables, actor.conf_id, after))
        return false
    owners.add(actor.guid)
    return true
}
export function takeHeroFavorLevelChange(state, context) {
    const owners = favorLevels.get(state)
    if (!owners) return false
    favorLevels.delete(state)
    // Gifts, dorm topics and dungeon grants already publish the profile.
    // Combat reports collect the actual hero and pet IDs inside their loop.
    if (context && owners.size) {
        const update = (context.heroGrowth ??= { owners: new Set(), skipHeroProfile: true })
        for (const id of owners) update.owners.add(id)
        update.attributesChanged = true
        update.skillsOnly = false
    }
    return true
}
export function markPamiHeroChange(state) {
    changed.add(state)
}
export function takePamiHeroChange(state) {
    return changed.delete(state)
}
