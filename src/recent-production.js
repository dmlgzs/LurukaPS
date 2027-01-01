import policy from '../configs/recent-production-policy.json' with { type: 'json' }
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { cookingProductIndex } from './cooking-output-catalogue.js'

const limit = policy.perBuildingGroup
ensure(
    policy.origin === 'LOCAL' &&
        policy.userApproved &&
        Number.isSafeInteger(limit) &&
        limit > 0 &&
        policy.recordOn === 'accepted-start' &&
        policy.cancel === 'keep' &&
        policy.history === 'no-backfill',
    'Invalid recent production policy',
    ErrorCode.GameConfig,
)

// CheckIsRecentProduct matches any variant of a food. Keep one entry per
// recipe but send the selected product ID, not the cook ID or the reward.
export function rememberProduction(tables, home, build, product, cookId) {
    const group = tables.find('home_building', build.build_id)?.groupId
    if (!group) return
    const saved = readDraftField(home, 'recentProduction') ?? {}
    const previous = Array.isArray(saved[group]) ? saved[group] : []
    const row = { guid: build.guid, product: product.id, ...(cookId && { cookId }) }
    if (previous[0]?.guid === row.guid && previous[0].product === row.product && previous[0].cookId === cookId) return
    const others = previous.filter((item) => item && (cookId ? item.cookId !== cookId : item.product !== product.id))
    home.recentProduction = { ...saved, [group]: [row, ...others.slice(0, limit - 1)] }
}

function stationRecipe(tables, build, product) {
    const station = tables.find('home_building_production', build.build_id)
    const recipe = tables.find(build.build_type === 8 ? 'accessory_product' : 'products', product)
    return station && recipe && String(recipe.group).split('|').includes(String(station.groupId)) ? recipe : undefined
}

// Only import explicit 6102 entries for placed instances in this capture.
// The DTO carries no timestamps. Replay batches in order, preserving the
// newest-first order already used by rememberProduction within each list.
export function restoreRecentProduction(tables, home, builds, homes, skipped) {
    let rejected = 0
    for (const data of homes) {
        for (const group of data.recent_products ?? []) {
            const entries = group.products ?? []
            for (let i = entries.length - 1; i >= 0; i--) {
                const { build_id, product_id } = entries[i]
                const build = builds.get(build_id)
                const product =
                    build?.locate && [2, 8, 10].includes(build.build_type) && stationRecipe(tables, build, product_id)
                if (!product) {
                    rejected++
                    continue
                }
                const cookId =
                    build.build_type === 8 ? undefined : cookingProductIndex(tables).byProduct.get(product_id)?.id
                rememberProduction(tables, home, build, product, cookId)
            }
        }
    }
    if (rejected) skipped.push(`${rejected} 条最近制作记录（建筑实例或配方与当前表不符）`)
}

// SyncHomeBuild reads RecentProductInfo.build_id as the instance GUID.
// When the original is stored, another placed instance in the same building
// group can still present its history. Never bind to an unrelated station.
export function recentProduction(tables, home) {
    const saved = readDraftField(home, 'recentProduction')
    if (!saved) return []
    const groups = new Map()
    for (const build of readDraftField(home, 'builds') ?? []) {
        if (!build.locate || ![2, 8, 10].includes(build.build_type)) continue
        const group = tables.find('home_building', build.build_id)?.groupId
        if (!group || !Array.isArray(saved[group])) continue
        if (!groups.has(group)) groups.set(group, new Map())
        groups.get(group).set(build.guid, build)
    }
    const result = []
    for (const [group, builds] of groups) {
        const fallback = builds.values().next().value
        const products = []
        for (const row of saved[group].slice(0, limit)) {
            if (!Number.isSafeInteger(row?.product) || row.product <= 0) continue
            const build = builds.get(row.guid) ?? fallback
            if (!stationRecipe(tables, build, row.product)) continue
            products.push({ product_id: row.product, build_id: build.guid })
        }
        if (products.length) result.push({ type: fallback.build_type, products })
    }
    return result
}
