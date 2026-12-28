import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { petView, hasPetDraft, editPet } from './roster-draft.js'
import { actorSlot } from './roster-index.js'
import { ensure } from './handlers/common.js'

export function completed(job, now) {
    if (job.workEpoch !== undefined) {
        ensure(
            Number.isSafeInteger(job.workEpoch) &&
                job.workEpoch > 0 &&
                Number.isSafeInteger(job.workCompleted) &&
                job.workCompleted >= 0 &&
                job.workCompleted <= job.count,
            'Invalid managed production progress',
            ErrorCode.GameConfig,
        )
        return job.workCompleted
    }
    return Math.min(job.count, Math.max(0, Math.floor((now - job.start) / job.seconds)))
}
function hatchPhase(job, now, done = completed(job, now)) {
    return now < job.start ? 1 : done ? 3 : 2
}
export function productionDue(state, now) {
    return Object.values(state.home?.productionJobs || {}).some((jobs) =>
        jobs.some(
            (j) =>
                completed(j, now) !== (j.reportedDone || 0) ||
                (j.kind === 'hatch' && hatchPhase(j, now) !== j.reportedPhase),
        ),
    )
}
// HomeBuildProduct contains only scalar fields. Compare slots in queue order
// without serializing both lists or treating key insertion order as an edit.
function sameProducts(current, next) {
    if (!Array.isArray(current) || current.length !== next.length) return false
    for (let i = 0; i < next.length; i++) {
        const before = current[i],
            after = next[i]
        if (!before) return false
        const keys = Object.keys(after)
        if (Object.keys(before).length !== keys.length) return false
        for (const key of keys) if (before[key] !== after[key]) return false
    }
    return true
}
export function refreshProduction(state, now) {
    if (!state.home) return false
    let changed = false
    for (const build of state.home.builds) {
        let jobs = readDraftField(state.home, 'productionJobs')?.[build.guid]
        if (!jobs) continue
        // Open the jobs only when this pass records something in them.
        if (
            jobs.some(
                (j) =>
                    j.reportedDone !== completed(j, now) ||
                    (j.kind === 'hatch' && j.reportedPhase !== hatchPhase(j, now)),
            )
        )
            jobs = state.home.productionJobs[build.guid]
        const wire = jobs.map((j) => {
            const done = completed(j, now)
            if (j.reportedDone !== done) j.reportedDone = done
            const product = {
                product_id: j.productId,
                product_guid: j.guid,
                total_count: j.count - done,
                finish_count: done - j.claimed,
                ...(j.workEpoch !== undefined
                    ? managedProjection(j)
                    : {
                          start_time: j.start + done * j.seconds,
                          finish_time: j.start + Math.min(j.count, done + 1) * j.seconds,
                          total_finish_time: j.start + j.count * j.seconds,
                      }),
            }
            // HomeBuildData.CanReward reads products[0].state for hatcheries.
            if (j.kind === 'hatch') {
                product.state = hatchPhase(j, now, done)
                if (j.reportedPhase !== product.state) j.reportedPhase = product.state
            }
            return product
        })
        const status = wire.some((product) => product.total_count > 0) ? 4 : 1
        const guid = build.station_pet_guid
        const pets = guid && guid !== '0' ? petView(state) : undefined
        const workerIndex = pets ? actorSlot(pets, guid) : -1
        const worker = pets?.[workerIndex]
        if (
            worker &&
            worker.work_build === build.guid &&
            [1, 2].includes(worker.work_status) &&
            worker.work_status !== (status === 4 ? 2 : 1)
        ) {
            // Some deferred requests share the pet collection. Copy only this
            // changed worker so a later rejected request cannot leak its status.
            if (hasPetDraft(state)) editPet(state, worker.guid, workerIndex).work_status = status === 4 ? 2 : 1
            else {
                state.pets = [...pets]
                state.pets[workerIndex] = { ...worker, work_status: status === 4 ? 2 : 1 }
            }
            state.petRevision = (state.petRevision || 0) + 1
            changed = true
        }
        if (build.status !== status || !sameProducts(build.product ?? [], wire)) {
            build.product = wire
            build.status = status
            changed = true
        }
        const eggs = jobs.filter((j) => j.kind === 'hatch')
        if (eggs.length || build.hatch) {
            const infos = eggs.map((j, i) => {
                const phase = j.reportedPhase
                const inventory = readDraftField(state, 'petEggs') ?? []
                const index = inventory.findIndex((e) => e.guid === j.eggGuid)
                if (index >= 0 && inventory[index].hatch_state !== phase) {
                    state.petEggs[index].hatch_state = phase
                    state.eggRevision = (state.eggRevision || 0) + 1
                }
                return {
                    egg_guid: j.eggGuid,
                    start_time: phase === 1 ? 0 : j.start,
                    finish_time: j.workProjection?.finish_time ?? j.start + j.seconds,
                    state: phase,
                    slot: i + 1,
                }
            })
            const hatch = { hatch_infos: infos },
                specials = eggs.map((j) => ({ product_guid: j.guid, extra_guid: j.eggGuid }))
            if (
                JSON.stringify(build.hatch) !== JSON.stringify(hatch) ||
                JSON.stringify(build.specials) !== JSON.stringify(specials)
            ) {
                build.hatch = hatch
                build.specials = specials
                changed = true
            }
        }
        const accessories = jobs.filter((job) => job.kind === 'accessory')
        if (accessories.length || build.specials?.some((info) => Object.hasOwn(info, 'designate_item_id'))) {
            const specials = [
                ...eggs.map((job) => ({ product_guid: job.guid, extra_guid: job.eggGuid })),
                ...accessories.map((job) => ({
                    product_guid: job.guid,
                    designate_item_id: job.designatedItemId ?? 0,
                    designate_item_type: job.designatedItemId ? 33 : 0,
                    designate_cost: (job.designateCosts ?? []).map((item) => ({
                        itemtype: item.itemtype,
                        itemid: item.itemid,
                        itemnum: item.itemnum,
                    })),
                    items: [],
                })),
            ]
            if (JSON.stringify(build.specials ?? []) !== JSON.stringify(specials)) {
                build.specials = specials
                changed = true
            }
        }
    }
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
export function rescheduleJobs(jobs, now) {
    let end = now
    for (const job of jobs) {
        if (job.workEpoch !== undefined) {
            end = Math.max(end, job.workProjection?.total_finish_time ?? now)
            continue
        }
        if (job.start > now) job.start = Math.max(now, end)
        end = Math.max(end, job.start + job.count * job.seconds)
    }
}

function managedProjection(job) {
    const projection = job.workProjection
    ensure(
        projection &&
            ['start_time', 'finish_time', 'total_finish_time'].every(
                (key) => Number.isSafeInteger(projection[key]) && projection[key] >= 0 && projection[key] <= 0xffffffff,
            ),
        'Invalid managed production wire projection',
        ErrorCode.GameConfig,
    )
    return projection
}
