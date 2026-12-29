import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { petByGuid } from './roster-draft.js'
import { ensure } from './handlers/common.js'

// Called after the request's bounded settlement. The last batch may already
// have finished, even for a request received in the same second as login.
export function requireFarmCaughtUp(state, policy, workerGuid) {
    if (!policy?.farm.busyOnPendingEdits) return
    const saved = readDraftField(readDraftBranch(state, 'home'), 'automation')
    if (!saved?.farm?.behind) return
    if (workerGuid !== undefined && (workerGuid === '0' || petByGuid(state, workerGuid)?.work_status !== 5)) return
    ensure(false, 'Farm is still settling offline work', ErrorCode.SysBusy)
}

// The hub and meals reserve an instance for removal purposes but are not
// production roles. A worker remains assigned even while its job is paused.
export function* homeWorkerIds(state, { includeIdle = false, includeWaterAnimation = false, now } = {}) {
    const home = readDraftBranch(state, 'home')
    if (includeIdle) yield* readDraftField(home, 'stationPets') ?? []
    for (const build of readDraftField(home, 'builds') ?? []) {
        if (build.station_pet_guid) yield build.station_pet_guid
        if (build.collect_build_data?.pet_guid) yield build.collect_build_data.pet_guid
        const farm = build.auto_info
        if (farm?.plant_pet) yield farm.plant_pet
        if (farm?.water_pet) yield farm.water_pet
        if (farm?.harvest_pet) yield farm.harvest_pet
        // A watering animation is interruptible but does not reserve a job.
        if (includeWaterAnimation && build.crop_info?.water_pet) yield build.crop_info.water_pet
        if (!includeIdle) continue
        // HomeBuildPetCanteen carries PetEatInfo, older saves may contain IDs.
        for (const meal of build.pet_canteen?.pets ?? []) {
            if (meal?.finish_time && meal.finish_time <= now) continue
            yield meal?.pet_guid ?? meal
        }
    }
    for (const ranch of Object.values(readDraftField(home, 'ranches') ?? {})) {
        if (ranch.harvest_pet) yield ranch.harvest_pet
        for (const slot of ranch.product_pets ?? []) if (slot.pet_guid) yield slot.pet_guid
    }
}

export function hasHomeJob(state, pet) {
    if (pet.work_build || [1, 2, 5, 6].includes(pet.work_status)) return true
    const guid = String(pet.guid)
    for (const id of homeWorkerIds(state)) if (String(id) === guid) return true
    return false
}
