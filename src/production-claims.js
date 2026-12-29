import { hatchProductReceipt, hatchReceipt } from './hatch-effects.js'
import { recordCrisisTrigger } from './crisis-surprise.js'
import { ErrorCode } from './error-codes.js'
import { recordActiveProgress } from './daily-active.js'
import { ensure } from './handlers/common.js'
import { ensureHome } from './home.js'
import { productionTables } from './production-tables.js'
import { grantRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { claimHatch, cancelHatch } from './hatching.js'
import { completed, refreshProduction, rescheduleJobs } from './production.js'
import { distinctProductionWork } from './production-identity.js'
import { recordProductionBatch } from './production-progress.js'
import { recordForgeProgressClaim } from './forge-progress.js'
import { refundAcquisitionContext } from './home-currency-acquisition.js'
import { productionJobOutput } from './production-output.js'
import { recordBattlePassProductionOutput } from './battle-pass-tasks.js'
import { sealProductionBonuses, takeProductionBonus } from './production-bonus.js'

export function multiplyProductionRows(rows, count) {
    return rows.map((row) => {
        const itemnum = row.itemnum * count
        ensure(
            Number.isSafeInteger(itemnum) && itemnum > 0 && itemnum <= 0xffffffff,
            'Production quantity overflow',
            ErrorCode.GameConfig,
        )
        return { ...row, itemnum }
    })
}
export function ownedProduction(c, guid) {
    const h = ensureHome(c.tables, c.state),
        b = h.builds.find((b) => b.guid === guid)
    ensure(b?.locate, 'Production building is not owned/placed', ErrorCode.HomeNoBuild)
    ensure([1, 4].includes(b.status), 'Building is under construction', ErrorCode.HomeBuildInvalidStatus)
    return { h, b }
}
// The work reconciler already refreshes the queue projection. Unmanaged
// production needs that projection even when no work service is configured.
export function refreshProductionQueues(c) {
    if (c.reconcileProductionWork) c.reconcileProductionWork()
    else refreshProduction(c.state, c.now)
}

export function claimProductionStock(c, request, { cancel = false } = {}) {
    const { b } = ownedProduction(c, request.guid)
    const outputs = []
    const { changed, ...result } = takeStock(c, b, request, { cancel, outputs })
    recordProductionBatch(c.tables, c.state, outputs)
    if (changed) refreshProductionQueues(c)
    // Reconciliation can replace the home draft, including this building.
    return { build: c.reconcileProductionWork ? c.state.home.builds.find((row) => row.guid === b.guid) : b, ...result }
}

// 6554 has already validated the complete set of buildings. Seal every
// due bonus once, before removing any job or releasing a worker.
export function claimProductionBatch(c, builds, add) {
    if (!builds.length) return
    if (c.randomInt) sealProductionBonuses(c.tables, c.state, c.now, c.randomInt)
    let changed = false
    const outputs = [],
        checkedBags = new Set()
    for (const build of builds) {
        const result = takeStock(c, build, { is_all: true }, { aggregate: true, outputs, checkedBags })
        add(build.build_type, result.reward)
        changed ||= result.changed
    }
    recordProductionBatch(c.tables, c.state, outputs)
    if (changed) refreshProductionQueues(c)
}

function takeStock(c, b, request, { cancel = false, aggregate = false, outputs, checkedBags }) {
    const tables = productionTables(c.tables),
        h = c.state.home
    const jobs = h.productionJobs?.[b.guid] || []
    const ids = request.is_all ? jobs.map((job) => job.guid) : request.product_guids
    ensure(
        Array.isArray(ids) &&
            (aggregate || ids.length > 0 || (request.is_all && !cancel)) &&
            ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff),
        'Invalid production selection',
        ErrorCode.HomeBuildInvalidReward,
    )
    const requested = new Set(ids)
    const byId = new Map()
    for (const job of jobs) {
        if (!requested.has(job.guid)) continue
        if (byId.has(job.guid)) {
            // A whole-station claim still has independent queue entries when
            // the work ledger proves that each one has a distinct identity.
            ensure(
                request.is_all && !cancel && distinctProductionWork(h, b.guid, jobs),
                'Ambiguous production job ID',
                ErrorCode.GameConfig,
            )
            break
        }
        byId.set(job.guid, job)
    }
    ensure(
        request.is_all || requested.size === ids.length,
        'Invalid production selection',
        ErrorCode.HomeBuildInvalidReward,
    )
    const selected = ids.map((id, index) => {
        const job = request.is_all ? jobs[index] : byId.get(id)
        if (!job && !cancel) {
            const receipt = hatchProductReceipt(c.state, b.guid, id)
            if (receipt) {
                ensure(!aggregate, 'Aggregate claim excludes incubation', ErrorCode.FunctionClosed)
                return { kind: 'hatch-receipt' }
            }
        }
        ensure(
            job,
            'Product is not in this building',
            cancel ? ErrorCode.ProductCancelNotEnough : ErrorCode.ProductTakeNotEnough,
        )
        ensure(!aggregate || job.kind !== 'hatch', 'Aggregate claim excludes incubation', ErrorCode.FunctionClosed)
        // The confirmation can outlive the running UI. Check the clock before
        // cancelling any selected job, even if the last 6518 still says running.
        if (cancel && job.kind === 'hatch')
            ensure(!completed(job, c.now), 'Egg has already finished hatching', ErrorCode.PetEggHatchStateFinish)
        return job
    })
    // petAction.lua closes pageExclusive on error, or after displaying a new pet.
    // Only a new request reaches this point. Transport retries use the saved reply.
    ensure(
        !selected.length || !selected.every((job) => job.kind === 'hatch-receipt'),
        'Egg already collected and no longer in the hatch queue',
        ErrorCode.PetEggNotInHatchQueue,
    )
    const rewards = [],
        triggeredAffixes = new Set()
    let claimed = 0
    if (!aggregate && c.randomInt) sealProductionBonuses(c.tables, c.state, c.now, c.randomInt)
    for (const job of selected) {
        if (job.kind === 'hatch-receipt') continue
        if (job.kind === 'hatch') {
            if (cancel) cancelHatch(c, job)
            else if (completed(job, c.now)) {
                rewards.push(claimHatch(c, job))
                const receipt = hatchReceipt(c.state, b.guid, job.eggGuid, job.guid)
                ensure(
                    receipt?.productGuid === job.guid,
                    'Completed hatch receipt is unavailable',
                    ErrorCode.GameConfig,
                )
                for (const id of receipt.triggered) triggeredAffixes.add(id)
                claimed++
            }
            continue
        }
        const done = completed(job, c.now),
            available = done - job.claimed
        if (available > 0) {
            const { rewards: output, productCounts } = productionJobOutput(job, job.claimed, available)
            const bonus = takeProductionBonus(tables, c.state, job)
            // Each job has a separate sealed quality, but all grants in this
            // claim only append. Reconcile the inventory cursor once per bag.
            const context =
                job.kind === 'accessory'
                    ? { forgeQuality: job.forgeQuality, checkedBags: (checkedBags ??= new Set()) }
                    : undefined
            rewards.push(...grantRewards(tables, c.state, bonus.length ? [...output, ...bonus] : output, 0, context))
            outputs.push({ build: b, rewards: output })
            recordCrisisTrigger(
                c,
                12018,
                output.reduce((total, row) => total + row.itemnum, 0),
            )
            recordBattlePassProductionOutput(c.tables, c.state, b, output, c.now)
            recordForgeProgressClaim(tables, c.state, job, output)
            job.claimed += available
            claimed += available
            h.craftCounts ??= {}
            for (const [productId, count] of productCounts) {
                const total = (h.craftCounts[productId] ?? 0) + count
                ensure(
                    Number.isSafeInteger(total) && total <= 0xffffffff,
                    'Production count overflow',
                    ErrorCode.GameConfig,
                )
                h.craftCounts[productId] = total
            }
            // 6111, a partially complete 6112 and a multi-station 6554 all
            // settle here. Re-evaluate their shared progress once at the end.
            c.productionCollected = true
            recordActiveProgress(tables, c.state, 15011, available, c.now)
        }
        if (cancel) {
            const unfinished = job.count - done
            if (unfinished > 0)
                rewards.push(
                    ...grantRewards(
                        tables,
                        c.state,
                        multiplyProductionRows(job.costs, unfinished),
                        0,
                        refundAcquisitionContext(),
                    ),
                )
        }
    }
    ensure(cancel || claimed > 0 || aggregate, 'No finished production available', ErrorCode.HomeBuildFinishNone)
    if (claimed || cancel) {
        // Remember retiring IDs even when the save had lost the counter.
        h.productionJobs[b.guid] = jobs.filter((job) => {
            if (!(cancel && requested.has(job.guid)) && job.claimed < job.count) return true
            if ((h.nextProductGuid ?? 1) <= job.guid) h.nextProductGuid = job.guid + 1
            return false
        })
        if (cancel) rescheduleJobs(h.productionJobs[b.guid], c.now)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
    }
    const accessory = selected.some((job) => job.kind === 'accessory'),
        operation = accessory
            ? cancel
                ? 'accessoryProductionCancel'
                : 'accessoryProductionFinish'
            : rewards.length && selected.some((job) => !['hatch', 'hatch-receipt'].includes(job.kind))
              ? cancel
                  ? 'productionCancel'
                  : 'productionFinish'
              : undefined
    return {
        changed: claimed > 0 || cancel,
        reward: {
            rewards,
            ...(operation ? { src: rewardSource(c.tables, operation) } : {}),
        },
        ...(!cancel ? { triggered_affix_ids: [...triggeredAffixes] } : {}),
    }
}
