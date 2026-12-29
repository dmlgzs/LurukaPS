import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { productionTables } from './production-tables.js'
import { parseRewards } from './rewards.js'
import { cookingOutputCatalogue } from './cooking-output-catalogue.js'
import policy from '../configs/production-progress-policy.json' with { type: 'json' }

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const catalogues = new WeakMap()
const categoryCatalogues = new WeakMap()
const cookingCatalogues = new WeakMap()
const unclassifiedCookingOutputs = new WeakMap()
ensure(
    policy.version === 1 &&
        policy.creditOn === 'successful-output-claim' &&
        policy.historical === 'do-not-reinterpret-untyped-counts' &&
        policy.officially_verified === false &&
        policy.categorySelector === 'WorldMapBuildType/common_item.type/resource3',
    'Invalid production progress policy',
    ErrorCode.GameConfig,
)

function catalogue(external) {
    const tables = productionTables(external)
    if (catalogues.has(tables)) return catalogues.get(tables)
    const buildingGroups = new Map(tables.get('home_building_group').map((row) => [row.groupId, row.type]))
    const buildings = new Map(tables.get('home_building').map((row) => [row.id, buildingGroups.get(row.groupId)]))
    const stationTypes = new Map()
    for (const station of tables.get('home_building_production')) {
        const type = buildings.get(station.id)
        if (![2, 8, 10].includes(type)) continue
        if (!stationTypes.has(station.groupId)) stationTypes.set(station.groupId, new Set())
        stationTypes.get(station.groupId).add(type)
    }
    const keys = new Set()
    const add = (groups, rewards) => {
        for (const group of String(groups).split('|').map(Number))
            for (const type of stationTypes.get(group) ?? [])
                for (const reward of rewards) {
                    keys.add(`${type}:${reward.itemtype}:${reward.itemid}`)
                    // Only the three current wildcard selector domains are established.
                    if (['2:10', '2:25', '8:33'].includes(`${type}:${reward.itemtype}`))
                        keys.add(`${type}:${reward.itemtype}:0`)
                }
    }
    for (const row of tables.get('products'))
        if (!row.notReleased && !row.isNeedPet) add(row.group, parseRewards(row.rewardId))
    // Current accessory jobs preserve a preselected type33 output. Do not use
    // obsolete products/group13 or pretend a wildcard identifies a specific leaf.
    for (const row of tables.get('accessory_product')) add(row.group, [{ itemtype: 33, itemid: 0 }])
    const result = { keys, buildings }
    catalogues.set(tables, result)
    return result
}

export function productionProgressRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 5 || tokens[0] !== 12018 || !tokens.every(uint)) return false
    const [, type, resource, id, target] = tokens
    return type > 0 && resource > 0 && target > 0 && catalogue(tables).keys.has(`${type}:${resource}:${id}`)
}

function history(state, visit) {
    const ledger = state.home?.productionProgress
    if (ledger === undefined) return { version: 1, counts: {} }
    ensure(
        object(ledger) && ledger.version === 1 && object(ledger.counts),
        'Malformed production progress history',
        ErrorCode.GameConfig,
    )
    for (const [key, count] of Object.entries(ledger.counts)) {
        const values = key.split(':').map(Number)
        ensure(
            values.length === 3 &&
                values.every((value) => uint(value) && value > 0) &&
                values.join(':') === key &&
                uint(count),
            'Malformed production progress counter',
            ErrorCode.GameConfig,
        )
        visit?.(values, count, key)
    }
    return ledger
}

// All three selectors share one validated view for this evaluation only.
// Do not consult the cooking or item catalogue for unrelated conditions.
function outputIndex(state, facts) {
    const cached = facts.get('production:history')
    if (cached) return cached
    const totals = new Map(),
        items = new Map()
    const { counts } = history(state, ([building, resource, id], value) => {
        if (!value) return
        const key = building + ':' + resource
        totals.set(key, (totals.get(key) ?? 0) + value)
        if (resource !== 3) return
        let rows = items.get(building)
        if (!rows) items.set(building, (rows = new Map()))
        rows.set(id, value)
    })
    const result = { counts, totals, items }
    facts.set('production:history', result)
    return result
}

// Called only after grantRewards succeeds, in the existing claim transaction.
// Refunds, hatch receipts, inventory/GM grants and portable crafting never call it.
export function recordProductionOutput(tables, state, build, rewards) {
    recordProductionBatch(tables, state, [{ build, rewards }])
}

export function recordProductionBatch(tables, state, outputs) {
    if (!outputs.length) return
    const { buildings } = catalogue(tables)
    const counts = {}
    // Copy while validating, then publish only after every new count fits.
    history(state, (_, count, key) => {
        counts[key] = count
    })
    for (const { build, rewards } of outputs) {
        const type = buildings.get(build.build_id)
        ensure(
            uint(type) && type > 0 && build.build_type === type,
            'Production building type does not match configuration',
            ErrorCode.GameConfig,
        )
        for (const row of rewards) {
            ensure(
                [row.itemtype, row.itemid, row.itemnum].every((value) => uint(value) && value > 0),
                'Invalid production progress output',
                ErrorCode.GameConfig,
            )
            const key = `${type}:${row.itemtype}:${row.itemid}`,
                next = (counts[key] ?? 0) + row.itemnum
            ensure(uint(next), 'Production progress overflow', ErrorCode.GameConfig)
            counts[key] = next
        }
    }
    markAchievementSource(state, 'production')
    markAchievementSource(state, 'production-category')
    markAchievementSource(state, 'cooking-variety')
    markAchievementSource(state, 'forge')
    state.home.productionProgress = { version: 1, counts }
}

export function productionProgressValue(tables, state, tokens, facts = new Map()) {
    if (!productionProgressRule(tables, tokens)) return null
    const [, type, resource, id] = tokens,
        key = `production:${type}:${resource}:${id}`
    if (facts.has(key)) return facts.get(key)
    const { totals, counts } = outputIndex(state, facts)
    const prefix = type + ':' + resource
    const count = id === 0 ? (totals.get(prefix) ?? 0) : (counts[prefix + ':' + id] ?? 0)
    ensure(Number.isSafeInteger(count) && count >= 0, 'Production progress total overflow', ErrorCode.GameConfig)
    facts.set(key, count)
    return count
}

const periodPrefix = 'home-product:'
export function productionProgressPeriodKey(type, output) {
    ensure(
        [type, output?.itemtype, output?.itemid].every((value) => uint(value) && value > 0),
        'Malformed production period source',
        ErrorCode.GameConfig,
    )
    return periodPrefix + [type, output.itemtype, output.itemid].join(':')
}
export function productionProgressPeriodValue(tables, counts, tokens) {
    if (!productionProgressRule(tables, tokens)) return null
    ensure(object(counts), 'Malformed production period counters', ErrorCode.GameConfig)
    const [, building, resource, id] = tokens
    let result = 0
    for (const [key, count] of Object.entries(counts)) {
        if (!key.startsWith(periodPrefix)) continue
        const values = key.slice(periodPrefix.length).split(':').map(Number)
        ensure(
            values.length === 3 &&
                values.every((value) => uint(value) && value > 0) &&
                values.join(':') === key.slice(periodPrefix.length) &&
                uint(count),
            'Malformed production period fact',
            ErrorCode.GameConfig,
        )
        // Previously accepted retired output IDs remain facts in the period;
        // current recipe membership is not a provenance rewrite or whitelist.
        if (values[0] === building && values[1] === resource && (id === 0 || values[2] === id)) result += count
    }
    ensure(Number.isSafeInteger(result) && result >= 0, 'Production period total overflow', ErrorCode.GameConfig)
    return result
}

// HomeProductsItemType shares the existing successful-claim ledger. The
// building selector is WorldMapBuildType; the second selector is common_item.type.
function categoryCatalogue(external) {
    const tables = productionTables(external)
    if (categoryCatalogues.has(tables)) return categoryCatalogues.get(tables)
    const itemCategories = new Map()
    for (const row of tables.get('common_item')) {
        ensure(
            uint(row.id) && row.id > 0 && uint(row.type) && !itemCategories.has(row.id),
            'Malformed production item category configuration',
            ErrorCode.GameConfig,
        )
        itemCategories.set(row.id, row.type)
    }
    const selectors = new Set()
    for (const key of catalogue(tables).keys) {
        const [building, resource, id] = key.split(':').map(Number)
        const category = itemCategories.get(id)
        if (resource === 3 && category > 0) selectors.add(building + ':' + category)
    }
    const result = { selectors, itemCategories }
    categoryCatalogues.set(tables, result)
    return result
}

export function productionCategoryRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 4 || tokens[0] !== 15021 || !tokens.every(uint)) return false
    const [, type, category, target] = tokens
    return type > 0 && category > 0 && target > 0 && categoryCatalogue(tables).selectors.has(type + ':' + category)
}

export function productionCategoryValue(tables, state, tokens, facts = new Map()) {
    if (!productionCategoryRule(tables, tokens)) return null
    const [, type, category] = tokens,
        key = 'production-category:' + type + ':' + category
    if (facts.has(key)) return facts.get(key)
    const { items } = outputIndex(state, facts)
    const { itemCategories } = categoryCatalogue(tables)
    let count = 0
    for (const [id, value] of items.get(type) ?? []) if (itemCategories.get(id) === category) count += value
    ensure(Number.isSafeInteger(count) && count >= 0, 'Production category total overflow', ErrorCode.GameConfig)
    facts.set(key, count)
    return count
}

function cookingCatalogue(external) {
    const tables = productionTables(external)
    ensure(
        policy.cookingVariety?.condition === 12210 &&
            policy.cookingVariety.selector === 'WorldMapBuildType10/resource3/versioned-quality-group' &&
            policy.cookingVariety.groupSources?.recipeGroups === 'products_multi_quality.id' &&
            policy.cookingVariety.groupSources?.legacyOutputRows === 'products_multi_quality.productGroup' &&
            policy.cookingVariety.quality === 'all-known-qualities-per-group' &&
            policy.cookingVariety.unknownOutputs === 'ignore-unmapped-with-once-log' &&
            policy.cookingVariety.officiallyVerified === false,
        'Invalid cooking variety progress policy',
        ErrorCode.GameConfig,
    )
    if (cookingCatalogues.has(tables)) return cookingCatalogues.get(tables)
    const result = { ...cookingOutputCatalogue(tables), tables }
    cookingCatalogues.set(tables, result)
    return result
}

export function cookingVarietyRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 12210 &&
        uint(tokens[1]) &&
        tokens[1] > 0 &&
        tokens[1] <= cookingCatalogue(tables).groups.size
    )
}

// All proven modern10201 routes use an owned cooking station, including remote
// HomeCenter access from the world. The current map never filters these facts.
export function cookingVarietyValue(tables, state, tokens, facts = new Map()) {
    if (!cookingVarietyRule(tables, tokens)) return null
    const key = 'cooking-variety:food-groups'
    if (facts.has(key)) return facts.get(key)
    const { items } = outputIndex(state, facts)
    const model = cookingCatalogue(tables),
        known = new Set()
    for (const id of items.get(10)?.keys() ?? []) {
        const group = model.outputGroups.get(id)
        if (group !== undefined) known.add(group)
        else if (!model.nonCookingOutputs.has(id)) {
            // Known mill outputs are silently outside this domain. Unmapped
            // old/failure outputs cannot invent a group or prevent rewards/login.
            let warned = unclassifiedCookingOutputs.get(model.tables)
            if (!warned) unclassifiedCookingOutputs.set(model.tables, (warned = new Set()))
            if (!warned.has(id)) {
                warned.add(id)
                console.warn('[cooking-variety]', JSON.stringify({ event: 'unmapped-output', itemId: id }))
            }
        }
    }
    facts.set(key, known.size)
    return known.size
}
