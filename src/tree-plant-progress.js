import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import policy from '../configs/tree-plant-progress-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (x) => x && typeof x === 'object' && !Array.isArray(x)
const catalogues = new WeakMap()
function catalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.countSource === 'successful-FieldPlant-root-after-cost-and-write' &&
            policy.countMode === 'cumulative-retained-after-removal' &&
            policy.species === 'home_seeds.cropID' &&
            policy.history === 'new-successes-only-no-old-tree-or-inventory-backfill' &&
            policy.upgrade === 'not-a-new-planting',
        'Invalid tree planting progress policy',
        ErrorCode.GameConfig,
    )
    const seeds = new Map(tables.get('home_seeds').map((row) => [row.id, row])),
        dna = new Set(tables.get('home_dnatree').map((row) => row.id)),
        items = new Map()
    for (const item of tables.get('common_item')) {
        if (item.type !== 310 || item.subType !== 33) continue
        const seed = seeds.get(item.subId)
        ensure(
            seed && positive(item.id) && !items.has(item.id),
            'Invalid special tree seed item mapping',
            ErrorCode.GameConfig,
        )
        if (seed.cropType !== 3 || !dna.has(seed.id)) continue
        ensure(positive(seed.id) && positive(seed.cropID), 'Invalid special tree species mapping', ErrorCode.GameConfig)
        items.set(item.id, { seedId: seed.id, cropId: seed.cropID })
    }
    catalogues.set(tables, items)
    return items
}
function ledger(state) {
    const old = state.home?.treePlantProgress
    if (old === undefined) return { version: 1, revision: 0, counts: {} }
    ensure(
        object(old) && old.version === 1 && uint(old.revision) && object(old.counts),
        'Invalid tree planting history',
        ErrorCode.GameConfig,
    )
    for (const [id, row] of Object.entries(old.counts))
        ensure(
            /^[1-9]\d*$/.test(id) &&
                positive(Number(id)) &&
                object(row) &&
                positive(row.seed_id) &&
                positive(row.crop_id) &&
                uint(row.count),
            'Invalid tree planting source record',
            ErrorCode.GameConfig,
        )
    return old
}
export function treePlantRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 12058 &&
        positive(tokens[1]) &&
        positive(tokens[2]) &&
        catalogue(tables).has(tokens[1])
    )
}
export function treePlantRevision(state) {
    return ledger(state).revision
}
export function treePlantValue(tables, state, tokens, facts = new Map()) {
    if (!treePlantRule(tables, tokens)) return null
    const crop = catalogue(tables).get(tokens[1]).cropId,
        key = 'tree-plants:' + crop
    if (!facts.has(key)) {
        const count = Object.values(ledger(state).counts)
            .filter((row) => row.crop_id === crop)
            .reduce((n, row) => n + row.count, 0)
        ensure(uint(count), 'Tree planting progress overflow', ErrorCode.GameConfig)
        facts.set(key, count)
    }
    return facts.get(key)
}

// The validated FieldPlant list has one entry per consumed seed/root. Follower
// cells, watering upgrades, transplantation and harvest never call this writer.
export function recordSuccessfulTreePlantings(tables, state, plantings) {
    const model = catalogue(tables),
        old = ledger(state),
        counts = { ...old.counts },
        seen = new Set()
    let changed = false
    for (const { itemId, config, build, fields } of plantings) {
        const source = model.get(itemId)
        if (!source) continue
        ensure(
            config.id === source.seedId &&
                config.cropID === source.cropId &&
                positive(build.guid) &&
                !seen.has(build.guid) &&
                fields[0]?.guid === build.guid &&
                build.crop_info?.seed_id === config.id &&
                build.crop_info.state === 1,
            'Invalid successful tree planting source',
            ErrorCode.GameConfig,
        )
        seen.add(build.guid)
        const previous = counts[itemId]
        ensure(
            !previous || (previous.seed_id === source.seedId && previous.crop_id === source.cropId),
            'Tree seed source definition changed',
            ErrorCode.GameConfig,
        )
        const count = (previous?.count ?? 0) + 1
        ensure(uint(count), 'Tree planting source count overflow', ErrorCode.GameConfig)
        counts[itemId] = { seed_id: source.seedId, crop_id: source.cropId, count }
        changed = true
    }
    if (!changed) return false
    const revision = old.revision + 1
    ensure(uint(revision), 'Tree planting revision overflow', ErrorCode.GameConfig)
    state.home = { ...state.home, treePlantProgress: { version: 1, revision, counts } }
    return true
}
