import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

// The four queue producers share a uint32 counter. A saved counter may lag
// behind the live jobs. Only commit the new high-water mark after admission.
export function nextProductionGuid(state, count = 1, hatchBuild) {
    const home = state.home
    let next = home.nextProductGuid ?? 1
    ensure(
        Number.isSafeInteger(next) && next > 0 && Number.isSafeInteger(count) && count > 0,
        'Invalid product GUID allocator',
        ErrorCode.GameConfig,
    )
    for (const queue of Object.values(readDraftField(home, 'productionJobs') ?? {})) {
        for (const job of queue) {
            ensure(
                Number.isSafeInteger(job.guid) && job.guid > 0 && job.guid <= 0xffffffff,
                'Invalid saved production job ID',
                ErrorCode.GameConfig,
            )
            next = Math.max(next, job.guid + 1)
        }
    }
    if (hatchBuild !== undefined) {
        // An old 6111 receipt can outlive its job; canceled jobs also keep a
        // payment binding. Only a new incubation can collide with these records.
        for (const receipt of Object.values(readDraftField(state, 'hatchReceipts') ?? {}))
            if (receipt?.buildGuid === hatchBuild && Number.isSafeInteger(receipt.productGuid))
                next = Math.max(next, receipt.productGuid + 1)
        const paid = readDraftField(state, 'hatchCardReceipts')
        while (next <= 0xffffffff && paid && Object.hasOwn(paid, hatchBuild + ':' + next)) next++
    }
    ensure(next + count - 1 <= 0xffffffff, 'Product GUID space exhausted', ErrorCode.GameConfig)
    return next
}

export function distinctProductionWork(home, buildGuid, jobs) {
    const ledger = readDraftField(home, 'productionWork')?.jobs
    const epochs = new Set()
    for (const job of jobs) {
        const work = ledger?.[job.workEpoch]
        if (
            job.kind === 'hatch' ||
            !work ||
            epochs.has(job.workEpoch) ||
            work.epoch !== job.workEpoch ||
            work.buildGuid !== String(buildGuid) ||
            work.productGuid !== job.guid ||
            work.productId !== job.productId ||
            work.kind !== (job.kind ?? 'ordinary') ||
            work.count !== job.count
        )
            return false
        epochs.add(job.workEpoch)
    }
    return true
}
