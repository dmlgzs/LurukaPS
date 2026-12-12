// Runtime table arrays are loaded once. Keep the validated index with its
// source array, so new exports and different table providers never share IDs.
const indexes = new WeakMap()
export function catalogIds(rows, maxId = Number.MAX_SAFE_INTEGER) {
    if (!Array.isArray(rows) || !rows.length) return undefined
    const prior = indexes.get(rows)
    if (prior?.ids.size === rows.length) return prior.max <= maxId ? prior.ids : undefined
    const ids = new Set()
    let max = 0
    for (const row of rows) {
        const id = row?.id
        if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) return undefined
        max = Math.max(max, id)
        ids.add(id)
    }
    indexes.set(rows, { ids, max })
    return max <= maxId ? ids : undefined
}
