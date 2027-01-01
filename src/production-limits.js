import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { buildingGroupLimit } from './home-grid.js'
import { ensure } from './handlers/common.js'

// Portable production records actual output by item, building production
// records claims by recipe. Only use an unambiguous one-to-one output as a
// portable counter. Neither inventory nor refunds can establish past crafts.
const catalogs = new WeakMap()
function quickCounters(tables) {
    let counters = catalogs.get(tables)
    if (counters) return counters
    counters = new Map()
    const sources = new Map()
    for (const recipe of tables.get('products')) {
        if (!recipe.isQuickProduct) continue
        for (const reward of String(recipe.rewardId).split('|')) {
            const [type, id, count] = reward.split('#').map(Number)
            if (type !== 3 || !id) continue
            const key = type + ':' + id
            sources.set(key, sources.has(key) || count !== 1 || !recipe.maxLimit ? null : recipe.id)
        }
    }
    for (const [key, product] of sources) if (product) counters.set(product, key)
    catalogs.set(tables, counters)
    return counters
}

const ordinary = (job) => !job.kind || job.kind === 'ordinary'

// GetCurNumByBuildingGroupId counts TotalNum (including placed and stored
// instances) plus totalCount + finishCount across all queues. Moving an
// instance, or claiming one already reserved, does not free another slot.
export function remainingBuildingCapacity(tables, state, buildingId) {
    const building = tables.find('home_building', buildingId)
    ensure(building, 'Missing production building reward', ErrorCode.BuildConfNotFound)
    const limit = buildingGroupLimit(tables, state, building.groupId)
    if (!limit) return Infinity
    const home = readDraftBranch(state, 'home')
    const matches = (id) => tables.find('home_building', id)?.groupId === building.groupId
    let used = 0
    for (const row of readDraftField(home, 'inventory') ?? []) {
        if (!matches(row.build_id)) continue
        ensure(
            Number.isSafeInteger(row.total_num) && row.total_num >= 0,
            'Invalid building inventory quantity',
            ErrorCode.GameConfig,
        )
        used += row.total_num
    }
    for (const queue of Object.values(readDraftField(home, 'productionJobs') ?? {}))
        for (const job of queue) {
            const reward = job.rewards?.[0]
            if (!ordinary(job) || reward?.itemtype !== 13 || !matches(reward.itemid)) continue
            const remaining = job.count - (job.claimed ?? 0)
            ensure(
                Number.isSafeInteger(remaining) &&
                    remaining >= 0 &&
                    Number.isSafeInteger(reward.itemnum) &&
                    reward.itemnum > 0,
                'Invalid queued building quantity',
                ErrorCode.GameConfig,
            )
            used += remaining * reward.itemnum
        }
    return Math.max(0, limit - used)
}

export function requireBuildingOutputCapacity(tables, state, output, count) {
    if (output?.itemtype !== 13) return
    ensure(
        output.itemnum * count <= remainingBuildingCapacity(tables, state, output.itemid),
        'Building production limit reached',
        ErrorCode.ProductNumOverLimit,
    )
}

export function requireProductionCapacity(tables, state, recipe, count, output) {
    ensure(Number.isInteger(count) && count > 0, 'Invalid production count', ErrorCode.HomeProductNotSendCount)
    ensure(
        Number.isSafeInteger(recipe.numberLimit) && recipe.numberLimit > 0,
        'Invalid production batch limit',
        ErrorCode.GameConfig,
    )
    ensure(count <= recipe.numberLimit, 'Production batch exceeds quantity limit', ErrorCode.HomeProductLimit)
    if (!recipe.maxLimit) return
    ensure(
        Number.isSafeInteger(recipe.maxLimit) && recipe.maxLimit > 0,
        'Invalid production limit',
        ErrorCode.GameConfig,
    )
    const home = readDraftBranch(state, 'home')
    let used = readDraftField(home, 'craftCounts')?.[recipe.id] ?? 0
    if (recipe.isQuickProduct) {
        const key = quickCounters(tables).get(recipe.id)
        ensure(key, 'Limited quick recipe has no unique output counter', ErrorCode.FunctionClosed)
        used += readDraftField(state, 'simpleProduced')?.[key] ?? 0
        for (const job of readDraftField(state, 'simpleProducts') ?? [])
            if (job.productId === recipe.id) used += job.count - (job.credited ?? job.finished ?? 0)
    }
    // Held across stations, including finished units waiting for 6111/6554.
    for (const queue of Object.values(readDraftField(home, 'productionJobs') ?? {}))
        for (const job of queue) {
            if (!ordinary(job)) continue
            const remaining = job.count - (job.claimed ?? 0)
            if (job.productId === recipe.id) used += remaining
            // HomeUtil.CheckProductInQueue also checks the saddle itself.
            // Use the stored output even after its recipe has been retired.
            else if (remaining > 0 && output?.itemtype === 25 && job.rewards?.[0]?.itemtype === 25)
                ensure(
                    job.rewards[0].itemid !== output.itemid,
                    'Saddle already queued',
                    ErrorCode.MountSaddleOverMaxNum,
                )
        }
    ensure(Number.isSafeInteger(used) && used >= 0, 'Invalid production count ledger', ErrorCode.GameConfig)
    ensure(used + count <= recipe.maxLimit, 'Production limit reached', ErrorCode.ProductNumOverLimit)
}

// HomeStore.GetHadNumWithProductQueueByProductId subtracts total_count
// (unfinished units) separately. Report completed units, including unclaimed
// stock, without advancing collection tasks until the player takes the items.
export function productionFormulas(tables, state, only) {
    const home = readDraftBranch(state, 'home')
    const counts = readDraftField(home, 'craftCounts') ?? {}
    let totals = only ? {} : counts
    const add = (id, quantity) => {
        if (!(quantity > 0) || (only && !only.has(id))) return
        if (totals === counts) totals = { ...counts }
        totals[id] = (totals[id] ?? counts[id] ?? 0) + quantity
    }
    const quick = readDraftField(state, 'simpleProduced')
    if (quick) for (const [id, key] of quickCounters(tables)) add(id, quick[key])
    for (const queue of Object.values(readDraftField(home, 'productionJobs') ?? {}))
        for (const job of queue) {
            const unclaimed = job.reportedDone - (job.claimed ?? 0)
            if (unclaimed > 0 && ordinary(job) && tables.find('products', job.productId)?.maxLimit > 0)
                add(job.productId, unclaimed)
        }
    return Object.entries(totals).map(([id, craft_count]) => ({ product_id: Number(id), craft_count }))
}
