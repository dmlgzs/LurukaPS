import { ErrorCode } from '../error-codes.js'
import { sealForgeProgressSource } from '../forge-progress.js'
import { productionTables } from '../production-tables.js'
import { productionMaterials } from '../production-materials.js'
import { qualityProductionRecipe } from '../cooking.js'
import { ensure } from './common.js'
import { displayRewards } from '../reward-display.js'
import { homeCondition } from '../home-grid.js'
import { parseRewards } from '../rewards.js'
import { spend, spendCurrency } from '../inventory.js'
import { productionSeconds } from '../production-time.js'
import { requireProductionCapacity, requireBuildingOutputCapacity } from '../production-limits.js'
import { ownedMountSaddles } from '../mounts.js'
import { rememberProduction } from '../recent-production.js'
import { accessoryProductionPlan } from '../accessory-production.js'
import { rollForgeQuality } from '../ornaments.js'
import {
    multiplyProductionRows as multiplied,
    ownedProduction as owned,
    claimProductionStock,
    refreshProductionQueues,
} from '../production-claims.js'
export function registerProduction(on, tables) {
    tables = productionTables(tables)
    on('ProductOrnamentStart', (c, r) => {
        const { h, b } = owned(c, r.build_guid),
            plan = accessoryProductionPlan(tables, c.state, b, r)
        // TODO: recover technologyExp's current contract before issuing gains.
        // Its second component is not a verified raw XP amount. The current
        // TechnologyStore consumes shared points independently of this tuple.
        h.productionJobs ??= {}
        const jobs = h.productionJobs[b.guid] ?? [],
            allJobs = Object.values(h.productionJobs).flat()
        ensure(
            h.nextProductGuid === undefined || (Number.isSafeInteger(h.nextProductGuid) && h.nextProductGuid > 0),
            'Invalid product GUID allocator',
            ErrorCode.GameConfig,
        )
        let next = Math.max(h.nextProductGuid ?? 1, ...allJobs.map((job) => job.guid + 1))
        ensure(next + r.count - 1 <= 0xffffffff, 'Product GUID space exhausted', ErrorCode.GameConfig)
        let start = Math.max(c.now, ...jobs.map((job) => job.start + job.count * job.seconds))
        ensure(
            Number.isSafeInteger(start) && start + r.count * plan.seconds <= 0xffffffff,
            'Production timestamp overflow',
            ErrorCode.GameConfig,
        )
        const bag = new Map()
        for (const cost of multiplied(plan.costs, r.count)) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) ?? 0) + cost.itemnum)
            else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        spend(c.state, bag, 0, c.now)
        for (let i = 0; i < r.count; i++) {
            // Local policy: retain the pool result with the accepted job so a
            // failed claim cannot reroll it. Official roll timing is unverified.
            const rewards = plan.target
                ? [{ ...plan.leaves.get(plan.target) }]
                : plan.drops.drops(plan.recipe.dropId, c.randomInt)
            ensure(
                rewards.length === 1 &&
                    rewards[0].itemtype === 33 &&
                    rewards[0].itemnum === 1 &&
                    plan.leaves.has(rewards[0].itemid),
                'Accessory production result is outside the validated pool',
                ErrorCode.GameConfig,
            )
            jobs.push({
                kind: 'accessory',
                forgeQuality: rollForgeQuality(tables, rewards[0].itemid, plan.laborScore, c.randomInt),
                forgeProgressSource: sealForgeProgressSource(tables, c.state, plan.recipe, plan.target, rewards),
                guid: next++,
                productId: plan.recipe.id,
                count: 1,
                claimed: 0,
                start,
                seconds: plan.seconds,
                costs: plan.costs,
                rewards,
                designatedItemId: plan.target,
                designateCosts: plan.locateCosts,
                reportedDone: 0,
            })
            start += plan.seconds
        }
        h.nextProductGuid = next
        h.productionJobs[b.guid] = jobs
        rememberProduction(tables, h, b, plan.recipe)
        refreshProductionQueues(c)
        return { rewards: [] }
    })
    on('ProductStart', (c, r) => {
        const { h, b } = owned(c, r.build_guid),
            recipe = tables.find('products', r.product_id),
            station = tables.find('home_building_production', b.build_id)
        ensure(recipe, 'Unknown production recipe', ErrorCode.ProductConfNotExist)
        ensure(station, 'Unknown production station', ErrorCode.BuildProductConfNotFound)
        ensure(
            String(recipe.group).split('|').map(Number).includes(station.groupId),
            'Recipe cannot be produced at this building',
            ErrorCode.BuildGroupInfoNotMatch,
        )
        ensure(
            homeCondition(recipe.unlockCondition, c.state),
            'Production recipe locked',
            ErrorCode.ProductUnlockCondition,
        )
        // Quality recipes supply their ingredients through CookRequest. Their
        // products.material is empty; accepting ProductStart would create free flour.
        ensure(!qualityProductionRecipe(tables, recipe.id), 'Quality production requires CookRequest materials')
        ensure(!recipe.isNeedPet, 'Pet-assisted production is not implemented', ErrorCode.FunctionClosed)
        ensure(!recipe.notReleased, 'Recipe not released', ErrorCode.ProductConfNotExist)
        requireProductionCapacity(tables, c.state, recipe, r.count)
        ensure(
            Number.isInteger(recipe.time) && recipe.time > 0,
            'Unsupported production duration',
            ErrorCode.HomeNoProductConf,
        )
        const rewards = parseRewards(recipe.rewardId)
        ensure(rewards.length > 0, 'Recipe uses unresolved reward logic', ErrorCode.HomeNoProductConf)
        requireBuildingOutputCapacity(tables, c.state, rewards[0], r.count)
        // HomeUtil.CheckBuildCanProduct checks the saddle reward itself.
        // A chest or GM grant has no corresponding production count.
        for (const reward of rewards) {
            if (reward.itemtype !== 25) continue
            ensure(
                tables.find('mount_saddle', reward.itemid),
                'Saddle definition unavailable',
                ErrorCode.MountSaddleConfNotFound,
            )
            ensure(
                !ownedMountSaddles(tables, c.state).includes(reward.itemid),
                'Saddle already owned',
                ErrorCode.MountSaddleOverMaxNum,
            )
        }
        const costs = productionMaterials(tables, recipe, r.select_material ?? [])
        ensure(
            costs.every((x) => [3, 10].includes(x.itemtype)),
            'Unsupported production material',
            ErrorCode.FunctionClosed,
        )
        ensure(
            rewards.every((x) => [3, 10, 13, 14, 25].includes(x.itemtype)),
            'Unsupported production reward',
            ErrorCode.FunctionClosed,
        )
        h.productionJobs ??= {}
        const jobs = h.productionJobs[b.guid] || []
        ensure(
            Number.isInteger(station.productionQueueNum) && station.productionQueueNum > 0,
            'Invalid production queue capacity',
            ErrorCode.HomeBuildNoProductConf,
        )
        ensure(jobs.length < station.productionQueueNum, 'Production queue is full', ErrorCode.ProductQueueFull)
        const seconds = productionSeconds(tables, c.state, b, recipe)
        const start = Math.max(c.now, ...jobs.map((j) => j.start + j.count * j.seconds))
        ensure(start + r.count * seconds <= 0xffffffff, 'Production timestamp overflow')
        const allCosts = multiplied(costs, r.count),
            bag = new Map()
        for (const cost of allCosts) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) || 0) + cost.itemnum)
            else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        if (bag.size) spend(c.state, bag, 0, c.now)
        const guid = h.nextProductGuid || 1
        ensure(guid <= 0xffffffff, 'Product GUID space exhausted')
        h.nextProductGuid = guid + 1
        jobs.push({
            guid,
            productId: recipe.id,
            count: r.count,
            claimed: 0,
            start,
            seconds,
            costs,
            rewards,
            reportedDone: 0,
        })
        h.productionJobs[b.guid] = jobs
        rememberProduction(tables, h, b, recipe)
        refreshProductionQueues(c)
        return { rewards: [] }
    })
    for (const cancel of [false, true])
        on(cancel ? 'ProductCancel' : 'ProductFinish', (c, r) => {
            const result = claimProductionStock(c, r, { cancel })
            // Project the final cards only after grants and refunds settle.
            // Game dispatch publishes inventory and instances before the ACK.
            result.reward.rewards = displayRewards(c.tables, result.reward.rewards)
            return result
        })
}
