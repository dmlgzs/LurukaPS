import { ErrorCode } from './error-codes.js'
import { altarSpace } from './element-storage.js'
import { takeFeedingEggs } from './collection-egg-affixes.js'
import policy from '../configs/home-collection-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { grantRewards } from './rewards.js'
import { eggBagSpace } from './eggs.js'
import { rewardSource } from './reward-source.js'
import { ensureCollectionData } from './home-collection.js'
import { worldCollectionConfiguration } from './world-collection.js'
import { collectionDropIds } from './collection-drop.js'
import { detachedCollectionPending, collectionStockSeal, detachedCollectionDrop } from './home-production-clock.js'

export function collectionClaimTargets(state, guids) {
    ensure(
        Array.isArray(guids) &&
            guids.length > 0 &&
            guids.length <= 1024 &&
            guids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff),
        'Invalid collection building selection',
        ErrorCode.InvalidArgument,
    )
    // Resolve after the other home-centre claims: production settlement may
    // have replaced the building rows originally selected by the caller.
    const requested = new Set(guids)
    ensure(requested.size === guids.length, 'Invalid collection building selection', ErrorCode.InvalidArgument)
    const targets = new Map()
    const add = (entry, type) => {
        const guid = entry.guid
        if (!requested.has(guid)) return
        ensure(!targets.has(guid), 'Collection building identity is ambiguous', ErrorCode.GameConfig)
        targets.set(guid, { guid, type, entry, data: type === 24 ? entry.collect_build_data : entry })
    }
    for (const build of state.home?.builds ?? [])
        if (build.build_type === 24 && build.locate && (build.status === 1 || build.status === 4)) add(build, 24)
    for (const site of Object.values(state.home?.worldCollections ?? {})) add(site, 55)
    ensure(targets.size === guids.length, 'Collection building is not owned or ready', ErrorCode.CollectBuildNotExist)
    return guids.map((guid) => targets.get(guid))
}
export function validateCollectionStock(tables, state, targets) {
    return targets.flatMap((target) => {
        if (target.type === 55) {
            const config = worldCollectionConfiguration(tables, target.entry.collect_id)
            ensure(
                config.building.id === target.entry.build_id,
                'Saved world collection building does not match its point',
                ErrorCode.GameConfig,
            )
        } else
            ensure(
                tables.find('home_building_homecollection', target.entry.build_id),
                'Missing home collection building definition',
                ErrorCode.GameConfig,
            )
        const items = target.data?.items ?? []
        ensure(Array.isArray(items), 'Invalid collection stock list', ErrorCode.GameConfig)
        return items.map((item) => {
            ensure(
                [item.item_id, item.item_type, item.item_num, item.source_product_id].every(
                    (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff,
                ),
                'Invalid saved collection reward',
                ErrorCode.GameConfig,
            )
            const seal = target.type === 24 ? collectionStockSeal(tables, state, target.guid, item) : undefined
            if (seal) return { target, item, drop: {}, seal }
            const product = tables.find('products_collection', item.source_product_id)
            ensure(product, 'Collection reward product is missing', ErrorCode.CollectProductConfNotFound)
            const drop = tables.find('home_drop', product.homeDropId)
            ensure(drop, 'Collection reward drop is missing', ErrorCode.CollectDropConfNotFound)
            ensure(
                drop.itemType === item.item_type && collectionDropIds(tables, drop).includes(item.item_id),
                'Collection reward does not match its product',
                ErrorCode.CollectProductnotMatch,
            )
            ensure(
                [3, 10, 14].includes(item.item_type),
                'Collection reward type requires support',
                ErrorCode.FunctionClosed,
            )
            return { target, item, drop }
        })
    })
}
export function mergeCollectionRewards(rewards) {
    const result = [],
        shared = new Map()
    for (const item of rewards) {
        if (item.guid) {
            result.push(item)
            continue
        }
        const key = item.itemtype + ':' + item.itemid
        let merged = shared.get(key)
        if (!merged) {
            merged = { ...item, itemnum: 0 }
            shared.set(key, merged)
            result.push(merged)
        }
        ensure(merged.itemnum + item.itemnum <= 0xffffffff, 'Collection reward quantity overflow', ErrorCode.GameConfig)
        merged.itemnum += item.itemnum
    }
    return result
}
function planAltarClaims(c, targets, stock) {
    const altars = new Set(
        targets.filter(
            (t) =>
                t.type === 24 &&
                c.tables.find('home_building_homecollection', t.entry.build_id)?.groupId ===
                    policy.elementAltar.buildingGroup,
        ),
    )
    if (!altars.size) return
    ensure(
        policy.elementAltar.overflow === 'retain-at-source' && policy.elementAltar.homeXp === 'when-stock-cleared',
        'Invalid altar policy',
        ErrorCode.GameConfig,
    )
    const space = new Map(),
        partial = new Set()
    for (const row of stock) {
        const { target, item } = row
        if (!altars.has(target) || item.item_type !== 10) continue
        const id = item.item_id
        if (!space.has(id)) space.set(id, altarSpace(c.tables, c.state, id))
        const free = space.get(id)
        if (free === undefined) continue
        row.take = Math.min(free, item.item_num)
        space.set(id, free - row.take)
        if (row.take < item.item_num) partial.add(target)
    }
    for (const row of stock)
        if (partial.has(row.target) && row.item.item_type === 10 && row.item.item_id === 1003) row.take = 0
}

// Both 6529 and the home-centre aggregate claim use this stock transaction.
// It does not send presentation notifications: each caller owns its reply.
export function claimCollectionStock(c, targets, { allowEmpty = false, requireAll = false } = {}) {
    const rows = validateCollectionStock(c.tables, c.state, targets)
    const detached = targets
        .filter((target) => target.type === 24)
        .flatMap((target) =>
            detachedCollectionPending(c.tables, c.state, target.guid).map((entry) => ({
                target,
                entry,
                item: entry.item,
                drop: detachedCollectionDrop(c.tables, entry),
            })),
        )
    ensure(rows.length + detached.length > 0 || allowEmpty, 'Collection storage is empty', ErrorCode.CollectRewardNull)
    const stock = [...rows, ...detached]
    planAltarClaims(c, targets, stock)
    // A stored building cannot expose leftover altar stock for another claim.
    if (requireAll)
        ensure(
            stock.every(({ take, item }) => take === undefined || take === item.item_num),
            'Not enough elemental storage to collect before storing',
            ErrorCode.HomeBuildCannotUnlocate,
        )
    const eggs = stock.filter(({ item }) => item.item_type === 14).reduce((n, { item }) => n + item.item_num, 0)
    if (eggs) ensure(eggs <= eggBagSpace(c.tables, c.state), 'Pet egg inventory is full', ErrorCode.EggBagNumIsMax)
    const checkedBags = eggs > 1 ? new Set() : undefined
    const byType = new Map(),
        remaining = new Map()
    for (const { target, item, drop, seal, entry, take = item.item_num } of stock) {
        const left = item.item_num - take
        if (left) {
            const rest = { ...item, item_num: left }
            if (entry) entry.item = rest
            else {
                if (!remaining.has(target)) remaining.set(target, [])
                remaining.get(target).push(rest)
                if (seal) seal.item = { ...rest }
            }
        }
        if (!take) continue
        const eggConstraints =
            item.item_type === 14 && drop && (drop.elementTypeId || drop.raceId)
                ? {
                      element_type: drop.elementTypeId ?? 0,
                      race: drop.raceId ?? 0,
                      product_id: entry?.original.product ?? item.source_product_id,
                      drop_id: drop.id,
                  }
                : undefined
        const rewards = grantRewards(
            c.tables,
            c.state,
            [{ itemtype: item.item_type, itemid: item.item_id, itemnum: take }],
            0,
            {
                randomInt: c.randomInt,
                eggConstraints,
                checkedBags,
                eggAffixBatches:
                    item.item_type === 14 && target.type === 24 && !entry
                        ? takeFeedingEggs(c.state, target.guid, item)
                        : undefined,
            },
        )
        if (!byType.has(target.type)) byType.set(target.type, [])
        byType.get(target.type).push(...rewards)
        if (seal) seal.claimed = !left
        if (entry) entry.claimed = !left
    }
    if (byType.size) {
        for (const target of targets) target.data.items = remaining.get(target) ?? []
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
    }
    return new Map([...byType].map(([type, rewards]) => [type, mergeCollectionRewards(rewards)]))
}
export function claimCollections(c, request) {
    ensure(
        !(request.source_build ?? 0),
        'Collection source-building variant requires support',
        ErrorCode.FunctionClosed,
    )
    ensureCollectionData(c.state)
    const targets = collectionClaimTargets(c.state, request.guid)
    const groups = claimCollectionStock(c, targets)
    return {
        rewards: mergeCollectionRewards([...groups.values()].flat()),
        src: rewardSource(c.tables, 'collectionHarvest'),
    }
}
