import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeBuffValues } from './home-buffs.js'
import { completed } from './production.js'
import { productionTables } from './production-tables.js'
import { petView } from './roster-draft.js'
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
// The lowest rarity, then the material used most: the "basic" ore, wood,
// leather or crop, not a rare catalyst.
function basicMaterial(tables, job) {
    const rows = (job.costs ?? [])
        .filter((cost) => cost.itemtype === 3)
        .map((cost) => ({ cost, rarity: tables.find('common_item', cost.itemid)?.rarity ?? 0 }))
    rows.sort((a, b) => a.rarity - b.rarity || b.cost.itemnum - a.cost.itemnum || a.cost.itemid - b.cost.itemid)
    return rows[0]?.cost ?? null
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
            pet = petView(state)?.find((row) => row.guid === String(build.station_pet_guid ?? '0')),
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
            if (!extra.length && !refund.length && !talent.length) continue
            const rewards = job.bonusRewards ?? [],
                material = basicMaterial(tables, job)
            for (let unit = from; unit < done; unit++) {
                if (job.kind !== 'accessory' && roll(rng, chanceOf(extra)))
                    for (const reward of job.cookingUnits?.[unit]?.rewards ?? job.rewards.slice(0, 1))
                        merge(rewards, { ...reward, itemnum: countOf(extra) })
                if (material) {
                    if (roll(rng, chanceOf(refund)))
                        merge(rewards, { itemtype: 3, itemid: material.itemid, itemnum: countOf(refund) })
                    if (roll(rng, chanceOf(talent)))
                        merge(rewards, { itemtype: 3, itemid: material.itemid, itemnum: 1 })
                }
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
