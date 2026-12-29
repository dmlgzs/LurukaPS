import policy from '../configs/home-collection-policy.json' with { type: 'json' }
import { homeBuffMatches, repairedCollectionBuffs, homeBuffValues } from './home-buffs.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const { group, buff, condition, lockAt } = policy.feedingEggs
const key = (item) => item.source_product_id + ':' + item.item_id

// Snapshot quantities before the fixed-cycle and per-drop producers merge
// their results. The private ranges omit unmodified (including old) stock.
export function feedingStockBefore(plan, items) {
    if (plan.station.groupId !== group) return
    return new Map(items.filter((i) => i.item_type === 14).map((i) => [key(i), i.item_num]))
}
export function sealFeedingEggs(tables, state, job, plan, items, before) {
    if (!before) return
    let sites
    for (const item of items) {
        if (item.item_type !== 14) continue
        const id = key(item),
            from = before.get(id) ?? 0,
            end = item.item_num
        if (from >= end) continue
        sites ??= repairedCollectionBuffs(tables, state, buff)
        const context = { [condition]: item.item_id }
        const values = homeBuffValues(tables, state, buff, context, plan.pet)
        for (const site of sites) if (homeBuffMatches(site, context)) values.push(site.values)
        if (!values.length) continue
        ensure(
            lockAt === 'stock-entry' && tables.find('home_buff', buff)?.algorithmType === 3,
            'Invalid feeding egg bonus rule',
            ErrorCode.GameConfig,
        )
        const delta = {}
        for (const row of values) {
            ensure(row.length > 0 && row.length % 2 === 0, 'Invalid egg affix bonus pairs', ErrorCode.GameConfig)
            for (let i = 0; i < row.length; i += 2) {
                const affix = row[i],
                    adjustment = row[i + 1]
                ensure(
                    Number.isSafeInteger(affix) && affix > 0 && Number.isSafeInteger(adjustment),
                    'Invalid egg affix bonus',
                    ErrorCode.GameConfig,
                )
                delta[affix] = (delta[affix] ?? 0) + adjustment
            }
        }
        const ledger = (job.eggAffixBatches ??= {})
        const batches = (ledger[id] ??= [])
        const last = batches.at(-1)
        if (last?.end === from && JSON.stringify(last.delta) === JSON.stringify(delta)) last.end = end
        else batches.push({ from, end, delta })
    }
}
export function takeFeedingEggs(state, guid, item) {
    const job = state.home.collectionProduction?.[guid],
        ledger = job?.eggAffixBatches
    if (!ledger) return
    const id = key(item),
        batches = ledger[id]
    if (!batches) return
    delete ledger[id]
    if (!Object.keys(ledger).length) delete job.eggAffixBatches
    return batches
}
