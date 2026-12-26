import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { ensurePetNotInKiboTour } from './kibo-tour-ledger.js'
import { clearProductionPetSlots } from './handlers/production-workers.js'
import { clearFarmPetSlots } from './handlers/farm-workers.js'
import { clearRanchPetSlots } from './ranch.js'

// Formation changes and wheel edits both confirm withdrawing a working pet.
// Release the role without deleting completed products or queued jobs.
export function prepareFormationPet(c, chosen, workError = ErrorCode.PetIsWorking) {
    ensurePetNotInKiboTour(c.state, chosen.guid)
    const status = chosen.work_status ?? 0
    ensure(
        [status, chosen.work_build ?? 0, chosen.capacity_id ?? 0].every(
            (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
        ),
        'Saved pet work role is malformed',
        ErrorCode.GameConfig,
    )
    ensure([0, 1, 2, 5, 6, 7].includes(status), 'Pet work role cannot be transferred', workError)
    const home = c.state.home,
        stationed = home?.stationPets ?? [],
        builds = home?.builds ?? []
    ensure(
        Array.isArray(stationed) && Array.isArray(builds),
        'Saved home worker references are malformed',
        ErrorCode.GameConfig,
    )
    const referenced = builds.some(
        (build) =>
            build.station_pet_guid === chosen.guid ||
            ['plant_pet', 'water_pet', 'harvest_pet'].some((key) => build.auto_info?.[key] === chosen.guid),
    )
    const changed = !!(
        chosen.work_status ||
        chosen.work_build ||
        chosen.capacity_id ||
        chosen.station_lock ||
        stationed.includes(chosen.guid) ||
        referenced
    )
    clearProductionPetSlots(c.state, chosen.guid, c.now)
    const farm = clearFarmPetSlots(c.state, chosen.guid),
        ranch = clearRanchPetSlots(c.state, chosen.guid)
    if (home && stationed.includes(chosen.guid)) home.stationPets = stationed.filter((guid) => guid !== chosen.guid)
    if (changed || farm || ranch) {
        chosen.work_status = 0
        chosen.work_build = 0
        chosen.capacity_id = 0
        chosen.station_lock = false
        c.state.homeRevision = (c.state.homeRevision ?? 0) + 1
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
    }
}
