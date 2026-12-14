import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/world-material-count-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    collectors = new WeakMap(),
    warned = new Set()
ensure(
    policy.version === 1 &&
        policy.approved === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 12003 &&
        policy.counting === 'one-successful-material-object-completion' &&
        policy.stages === 'final-only' &&
        policy.claimScope === 'current-object-life' &&
        policy.quantityMultiplier === false &&
        policy.historyBackfill === false,
    'Invalid world material collection count policy',
    ErrorCode.GameConfig,
)
function warn(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(
        '[world-material-count] ' + JSON.stringify({ reason, action: 'preserve-unknown-statistics-continue-reward' }),
    )
}
function read(state) {
    const saved = state.worldMaterialCollectionProgress
    if (saved === undefined) return { version: 1, count: 0, revision: 0 }
    if (!object(saved) || saved.version !== 1 || !uint(saved.count) || !uint(saved.revision)) {
        warn('unproven-saved-count')
        return null
    }
    return saved
}
function materialSpawners(tables) {
    if (!collectors.has(tables)) {
        const ids = new Set()
        for (const row of tables.get('world_collecting')) {
            if (row.itemType !== 3) continue
            for (const token of String(row.spawnerId).split('|')) {
                const id = Number(token)
                if (uint(id) && id > 0 && tables.find('world_spawner', id)?.objectType === 12) ids.add(id)
            }
        }
        collectors.set(tables, ids)
    }
    return collectors.get(tables)
}
export function worldMaterialCountRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 12003 &&
        uint(tokens[1]) &&
        tokens[1] > 0 &&
        tables.find('common_condition', 12003)?.name === 'BigWorldCollect'
    )
}
export function worldMaterialCountValue(state) {
    return read(state)?.count ?? null
}
export function recordWorldMaterialCollection(tables, state, row, spawner, full, claims, rewards, elemental = false) {
    if (
        !full ||
        !object(claims) ||
        claims.material_count_v1 ||
        spawner.objectType !== 12 ||
        row.isstory !== 0 ||
        row.statusReward ||
        tables.find('world_city', state.world.map_id)?.type !== 1 ||
        (!elemental && !materialSpawners(tables).has(spawner.id)) ||
        !rewards.some((r) => r.itemtype === 3 && uint(r.itemnum) && r.itemnum > 0)
    )
        return false
    const old = read(state)
    if (!old) return false
    markAchievementSource(state, 'world-material-collection')
    state.worldMaterialCollectionProgress = {
        version: 1,
        count: Math.min(0xffffffff, old.count + 1),
        revision: Math.min(0xffffffff, old.revision + 1),
    }
    // Reuse the accepted object's existing claim generation. Daily resource
    // refresh clears claims, so a later life can produce one genuine new gain.
    // Never replay these receipts into a missing legacy counter.
    claims.material_count_v1 = true
    return true
}
