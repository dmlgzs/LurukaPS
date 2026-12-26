import { ErrorCode } from '../error-codes.js'
import { productionTables } from '../production-tables.js'
import { productionMaterials } from '../production-materials.js'
import { requireProductionCapacity } from '../production-limits.js'
import { ensure } from './common.js'
import { parseRewards, grantRewards } from '../rewards.js'
import { spend, spendCurrency } from '../inventory.js'
import { homeCondition } from '../home-grid.js'
import { completed } from '../production.js'
import { refundAcquisitionContext } from '../home-currency-acquisition.js'
import { settleSimpleProducts, multiplySimpleRows, rememberClosedSimpleProduct } from '../simple-production.js'

export function registerSimpleProduction(on, tables) {
    tables = productionTables(tables)
    const publish = (c, settled) => {
        if (settled.formula) c.pushBefore('CSProtoHomeSync', { formula: settled.formula })
        // Game inserts 11014 after the settled inventory and ornament
        // deltas, before either empty response invokes the UI callback.
        c.simpleProductUpdate = settled
    }
    const start = (c, r, ornament = false) => {
        const recipe = tables.find('products', r.product_id)
        ensure(recipe && !recipe.notReleased, 'Unknown quick-production recipe', ErrorCode.ProductConfNotExist)
        ensure(recipe.isQuickProduct === 1, 'Recipe does not support quick production', ErrorCode.InvalidArgument)
        ensure(!r.build_guid, 'Quick production must not use a building')
        ensure(
            homeCondition(recipe.unlockCondition, c.state),
            'Production recipe locked',
            ErrorCode.ProductUnlockCondition,
        )
        ensure(!recipe.isNeedPet, 'Pet-assisted quick production is not implemented', ErrorCode.FunctionClosed)
        requireProductionCapacity(tables, c.state, recipe, r.count)
        ensure(
            Number.isInteger(recipe.time) && recipe.time > 0 && c.now + r.count * recipe.time <= 0xffffffff,
            'Invalid production duration',
            ErrorCode.HomeNoProductConf,
        )
        const costs = productionMaterials(tables, recipe, r.select_material ?? []),
            rewards = parseRewards(recipe.rewardId)
        // The current accessory page sends ordinary 11010 when build_guid=0.
        // Select the output validation from the recipe, not the request ID.
        ornament ||= rewards.some((reward) => reward.itemtype === 33)
        ensure(costs.length && rewards.length, 'Missing quick-production costs or rewards', ErrorCode.HomeNoProductConf)
        ensure(
            costs.every((x) => [3, 10].includes(x.itemtype)),
            'Unsupported quick-production material',
            ErrorCode.FunctionClosed,
        )
        ensure(
            rewards.every((x) => (ornament ? x.itemtype === 33 : [3, 10].includes(x.itemtype))),
            'Unsupported quick-production output configuration',
            ErrorCode.FunctionClosed,
        )
        if (ornament) {
            ensure(!r.ornament_guid, 'This quick recipe does not consume an existing ornament')
            for (const reward of rewards) {
                const custom = tables.find('accessory_customed', reward.itemid)
                ensure(
                    custom && tables.find('accessory', custom.accessoryId),
                    'Ornament output configuration unavailable',
                    ErrorCode.OrnamentConfFail,
                )
                ensure(
                    !r.designated_item_id || r.designated_item_id === custom.accessoryId,
                    'Designated ornament is not an output of this recipe',
                )
            }
        }
        const settled = settleSimpleProducts(tables, c.state, c.now)
        // Current HomeStoreModule_Product.OnIsHadIdleQueueWithFastProduct.
        const jobs = (c.state.simpleProducts ??= [])
        ensure(jobs.length < 4, 'Quick-production queue is full', ErrorCode.ProductQueueFull)
        const allCosts = multiplySimpleRows(costs, r.count),
            bag = new Map()
        for (const cost of allCosts) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) ?? 0) + cost.itemnum)
            else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        if (bag.size) spend(c.state, bag, 0, c.now)
        const guid = c.state.nextSimpleProductGuid ?? 1
        ensure(Number.isInteger(guid) && guid > 0 && guid <= 0xffffffff, 'Quick-production GUID exhausted')
        c.state.nextSimpleProductGuid = guid + 1
        jobs.push({
            guid,
            productId: recipe.id,
            count: r.count,
            credited: 0,
            reportedDone: 0,
            start: c.now,
            seconds: recipe.time,
            costs,
            rewards,
        })
        publish(c, settled)
        return {}
    }
    on('SimpleProductStart', (c, r) => start(c, r))
    on('SimpleProductOrnamentStart', (c, r) => start(c, { ...r, count: r.count ?? 1 }, true))
    on('SimpleProductCancel', (c, r) => {
        const known =
            (c.state.simpleProducts ?? []).some((job) => job.guid === r.u32) ||
            (c.state.simpleProductCompleted ?? []).includes(r.u32)
        ensure(known, 'Quick-production job not found', ErrorCode.ProductCancelNotEnough)
        const settled = settleSimpleProducts(tables, c.state, c.now),
            jobs = c.state.simpleProducts ?? [],
            job = jobs.find((x) => x.guid === r.u32)
        let refund = []
        if (job) {
            const unfinished = job.count - completed(job, c.now)
            if (unfinished)
                refund = grantRewards(
                    tables,
                    c.state,
                    multiplySimpleRows(job.costs, unfinished),
                    0,
                    refundAcquisitionContext(),
                )
            c.state.simpleProducts = jobs.filter((x) => x.guid !== job.guid)
            rememberClosedSimpleProduct(c.state, job.guid)
        }
        settled.rewards.push(...refund)
        if (!settled.dels.includes(r.u32)) settled.dels.push(r.u32)
        publish(c, settled)
        return {}
    })
}
