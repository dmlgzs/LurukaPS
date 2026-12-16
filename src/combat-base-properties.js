import { arenaBaseProperties } from './npc-kibo-properties.js'

// Only the conversion of ordered wire totals is reusable. Never retain actors,
// mutable modules, live property changes or an account's transaction draft.
const caches = new WeakMap()
const numeric = new Float64Array(1)
const words = new Uint32Array(numeric.buffer)
function totalsKey(totals) {
    if (!totals.size || totals.size > 256) return
    if (totals[Symbol.iterator] !== Map.prototype[Symbol.iterator] || totals.forEach !== Map.prototype.forEach) {
        let key = ''
        for (const [id, value] of totals) {
            if (!Number.isSafeInteger(id) || !Number.isFinite(value)) return
            key += id + ':' + value + ';'
        }
        return key || undefined
    }
    let key = totals.size,
        valid = true
    totals.forEach((value, id) => {
        if (!valid) return
        if (!Number.isSafeInteger(id) || !Number.isFinite(value)) {
            valid = false
            return
        }
        numeric[0] = id
        key = Math.imul(key ^ words[0] ^ words[1], 16777619)
        numeric[0] = value === 0 ? 0 : value
        key = Math.imul(key ^ words[0] ^ words[1], 16777619)
    })
    return valid ? key >>> 0 : undefined
}
function sameTotals(totals, entry) {
    if (!entry.ids) return true // Legacy iterator signatures already encode every ordered scalar.
    let index = 0,
        equal = entry.ids.length === totals.size
    totals.forEach((value, id) => {
        if (id !== entry.ids[index] || value !== entry.values[index]) equal = false
        index++
    })
    return equal && index === entry.ids.length
}
export function combatBases(tables, totals) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    const key = totalsKey(totals)
    const hit = key === undefined ? undefined : cache.get(key)
    // Fingerprints only select a candidate. Exact values and order decide a hit.
    if (hit && sameTotals(totals, hit)) return hit.bases
    const bases = arenaBaseProperties(tables, {
        attrs: Array.from(totals, ([attr_id, value]) => ({ attr_id, attr_val: String(value) })),
    })
    if (key !== undefined) {
        let ids, values
        if (typeof key === 'number') {
            ids = []
            values = []
            totals.forEach((value, id) => {
                ids.push(id)
                values.push(value)
            })
        }
        for (const row of Object.values(bases)) Object.freeze(row)
        if (hit) cache.delete(key)
        if (cache.size >= 32) cache.delete(cache.keys().next().value)
        cache.set(key, { ids, values, bases: Object.freeze(bases) })
    }
    return bases
}
