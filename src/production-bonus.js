import policy from '../configs/production-bonus-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeBuffValues } from './home-buffs.js'
import { completed } from './production.js'
import { productionTables } from './production-tables.js'
import { productionWorker } from './production-time.js'
import { readDraftField } from './dirty-rows.js'
import { remainingBuildingCapacity } from './production-limits.js'

// Crafting bonuses, decided once per finished unit while the pet that made it
// is still at the station, and sealed on the job until the player collects:
//   2022 technology "chance#count": extra copies of the finished product
//   2023 technology "chance#count" plus later "chance" levels, and
//   2013 the pet's talent: one basic material comes back
// The descriptions name the chance and amount. Rolling per finished unit and
// the choice of the basic material are local.
function roll(rng, chance) {
    if (!(chance > 0)) return false
    const value = rng(10000)
    ensure(Number.isSafeInteger(value) && value >= 0 && value < 10000, 'Invalid crafting roll', ErrorCode.InvalidLogic)
    return value < chance
}
// 2023 is restricted to paid basic resources. The smelter condition
// (station type 5) returns ore, while the handwork nodes list wood,
// stone, leather and textile crops. A pet's 2013 has its own conditions.
const returnable = new WeakMap()
function technologyMaterials(tables) {
    const game = tables.get('game')
    let ids = returnable.get(game)
    if (!ids) {
        const raw = game.find((row) => row.title === 'HOME_TECHNOLOGY_RESOURCE_RETURN')?.value
        const values = String(raw ?? '')
            .split('|')
            .map(Number)
        ensure(
            values.every((id) => Number.isSafeInteger(id) && id > 0),
            'Invalid technology material return list',
            ErrorCode.GameConfig,
        )
        ids = new Set(values)
        returnable.set(game, ids)
    }
    return ids
}
const handworkTypes = new Set([300, 301, 302, 305])
ensure(
    policy.origin === 'LOCAL' && policy.userApproved && typeof policy.preferListedTalentMaterial === 'boolean',
    'Invalid production bonus policy',
    ErrorCode.GameConfig,
)

// LOCAL tie break within a tier: lowest rarity, then most consumed, then lowest ID.
function prefer(best, cost, rarity, listed) {
    if (!best) return true
    if (listed !== best.listed) return listed
    if (rarity !== best.rarity) return rarity < best.rarity
    if (cost.itemnum !== best.cost.itemnum) return cost.itemnum > best.cost.itemnum
    return cost.itemid < best.cost.itemid
}

// Scan actual per-unit costs once, including the selected ingredients.
// The list is a preference for 2013 but a requirement for 2023.
function returnMaterials(tables, job, stationType, hasTalent) {
    const eligible = stationType || policy.preferListedTalentMaterial ? technologyMaterials(tables) : null
    let technology, talent
    for (const cost of job.costs ?? []) {
        if (cost.itemtype !== 3 || !(cost.itemnum > 0)) continue
        const listed = eligible?.has(cost.itemid) ?? false
        if (!hasTalent && !listed) continue
        const row = tables.find('common_item', cost.itemid)
        const rarity = row?.rarity ?? 0
        const preferred = policy.preferListedTalentMaterial && listed
        if (hasTalent && prefer(talent, cost, rarity, preferred)) talent = { cost, rarity, listed: preferred }
        if (
            stationType &&
            listed &&
            (stationType === 5 ? row?.type === 303 : handworkTypes.has(row?.type)) &&
            prefer(technology, cost, rarity, true)
        )
            technology = { cost, rarity, listed: true }
    }
    return { refundItem: technology?.cost, talentItem: talent?.cost }
}
const chanceOf = (values) =>
    Math.min(
        10000,
        values.reduce((sum, [chance]) => sum + chance, 0),
    )
const countOf = (values) => Math.max(1, ...values.map(([, count]) => count || 1))
function merge(list, item) {
    const row = list.find((entry) => entry.itemtype === item.itemtype && entry.itemid === item.itemid)
    if (row) row.itemnum += item.itemnum
    else list.push({ ...item })
}
export function sealProductionBonuses(tables, state, now, rng) {
    const saved = state.home && readDraftField(state.home, 'productionJobs')
    if (!saved || !Object.values(saved).some((jobs) => jobs.length)) return false
    tables = productionTables(tables)
    let changed = false
    for (const build of state.home.builds) {
        const pending = saved[build.guid]
        if (!pending?.some((job) => job.kind !== 'hatch' && completed(job, now) !== job.bonusThrough)) continue
        const type = tables.find('home_building_production', build.build_id)?.type,
            pet = productionWorker(tables, state, build),
            context = { 2021: type },
            extra = homeBuffValues(tables, state, 2022, context, pet),
            refund = homeBuffValues(tables, state, 2023, context, pet),
            talent = homeBuffValues(tables, state, 2013, context, pet)
        for (const job of state.home.productionJobs[build.guid]) {
            if (job.kind === 'hatch') continue
            const done = completed(job, now),
                // Units finished before this rule existed are not rolled.
                from = job.bonusThrough ?? (job.claimed || done === job.count ? done : 0)
            if (job.bonusThrough !== done) {
                job.bonusThrough = done
                changed = true
            }
            if (from >= done || (!extra.length && !refund.length && !talent.length)) continue
            const rewards = job.bonusRewards ?? [],
                { refundItem, talentItem } =
                    refund.length || talent.length
                        ? returnMaterials(tables, job, refund.length && type, talent.length > 0)
                        : {},
                extraChance = job.kind === 'accessory' ? 0 : chanceOf(extra),
                extraCount = countOf(extra),
                refundChance = chanceOf(refund),
                refundCount = countOf(refund),
                talentChance = chanceOf(talent)
            if (!extraChance && !refundItem && !talentItem) continue
            for (let unit = from; unit < done; unit++) {
                if (roll(rng, extraChance))
                    for (const reward of job.cookingUnits?.[unit]?.rewards ?? job.rewards.slice(0, 1))
                        merge(rewards, { ...reward, itemnum: extraCount })
                if (refundItem && roll(rng, refundChance))
                    merge(rewards, { itemtype: 3, itemid: refundItem.itemid, itemnum: refundCount })
                if (talentItem && roll(rng, talentChance))
                    merge(rewards, { itemtype: 3, itemid: talentItem.itemid, itemnum: 1 })
            }
            if (rewards.length) job.bonusRewards = rewards
        }
    }
    return changed
}
export function takeProductionBonus(tables, state, job) {
    const rewards = job.bonusRewards ?? []
    delete job.bonusRewards
    if (!rewards.some((reward) => reward.itemtype === 13 || reward.itemtype === 25)) return rewards
    // The paid output is still reserved in the queue at this point, including
    // other stations and unfinished units. Only a surplus copy can be trimmed.
    // A saddle grants one permanent unlock, never another inventory instance.
    return rewards.flatMap((reward) => {
        if (reward.itemtype === 25) return []
        if (reward.itemtype !== 13) return [reward]
        const itemnum = Math.min(reward.itemnum, remainingBuildingCapacity(tables, state, reward.itemid))
        return itemnum > 0 ? [{ ...reward, itemnum }] : []
    })
}
