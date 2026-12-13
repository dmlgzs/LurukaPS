import { arenaBaseProperties } from './npc-kibo-properties.js'

// Only the conversion of ordered wire totals is reusable. Never retain actors,
// mutable modules, live property changes or an account's transaction draft.
const caches = new WeakMap()
export function combatBases(tables, totals) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    let key = ''
    if (totals.size <= 256) {
        for (const [id, value] of totals) {
            if (!Number.isSafeInteger(id) || !Number.isFinite(value)) {
                key = ''
                break
            }
            key += id + ':' + value + ';'
        }
    }
    const hit = key && cache.get(key)
    if (hit) return hit
    const bases = arenaBaseProperties(tables, {
        attrs: Array.from(totals, ([attr_id, value]) => ({ attr_id, attr_val: String(value) })),
    })
    if (key) {
        for (const row of Object.values(bases)) Object.freeze(row)
        if (cache.size >= 32) cache.delete(cache.keys().next().value)
        cache.set(key, Object.freeze(bases))
    }
    return bases
}
