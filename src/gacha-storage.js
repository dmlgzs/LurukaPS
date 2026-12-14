// The draw service persists the rule metadata it used, even for pools that
// later retire. Never infer a shared count solely from the banner category.
const prefix = '@pity:'
function references(pool) {
    const byId = new Map()
    if (!Number.isSafeInteger(pool?.gacha_type) || pool.gacha_type <= 0 || !Array.isArray(pool.guarantee_groups))
        return byId
    for (const rule of pool.guarantee_groups) {
        if (
            rule?.inherit !== 1 ||
            !Number.isSafeInteger(rule.group) ||
            rule.group <= 0 ||
            !Number.isSafeInteger(rule.type) ||
            rule.type < 0
        )
            continue
        byId.set(rule.pity_id, prefix + [pool.gacha_type, rule.group, rule.type].join(':'))
    }
    return byId
}
export function splitPity(pools) {
    const shared = new Map(),
        result = Object.create(null)
    for (const [id, pool] of Object.entries(pools)) {
        if (id.startsWith(prefix)) throw Error('Reserved gacha storage key')
        result[id] = pool
        if (!Array.isArray(pool?.pity)) continue
        const keys = references(pool)
        for (const [i, row] of pool.pity.entries()) {
            const key = keys.get(row.pity_id)
            if (!key || !Number.isSafeInteger(row.pity_count) || typeof row.is_completed !== 'boolean') continue
            let entry = shared.get(key)
            if (!entry)
                shared.set(key, (entry = { pity_count: row.pity_count, is_completed: row.is_completed, links: [] }))
            if (entry.pity_count !== row.pity_count || entry.is_completed !== row.is_completed) entry.conflict = true
            entry.links.push([id, i])
        }
    }
    for (const [key, { pity_count, is_completed, links, conflict }] of shared) {
        if (conflict || links.length < 2) continue
        result[key] = { pity_count, is_completed, links }
        for (const [id, i] of links) {
            if (result[id] === pools[id]) result[id] = { ...pools[id], pity: pools[id].pity.slice() }
            const { pity_count: count, is_completed: complete, ...rest } = result[id].pity[i]
            result[id].pity[i] = rest
        }
    }
    return result
}
export function joinPity(rows) {
    const result = { ...rows }
    for (const [key, entry] of Object.entries(rows)) {
        if (!key.startsWith(prefix)) continue
        delete result[key]
        const { pity_count, is_completed, links } = entry
        if (
            !Array.isArray(links) ||
            links.length < 2 ||
            !Number.isSafeInteger(pity_count) ||
            typeof is_completed !== 'boolean'
        )
            throw Error('Invalid shared pity counter')
        for (const [id, i] of links) {
            const pool = result[id],
                row = pool?.pity?.[i]
            if (
                !row ||
                references(pool).get(row.pity_id) !== key ||
                row.pity_count !== undefined ||
                row.is_completed !== undefined
            )
                throw Error('Invalid shared pity reference')
            if (pool === rows[id]) result[id] = { ...pool, pity: pool.pity.slice() }
            result[id].pity[i] = { ...row, pity_count, is_completed }
        }
    }
    return result
}
