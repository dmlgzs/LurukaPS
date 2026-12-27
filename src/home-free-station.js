import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { completed } from './production.js'
import { stopCollection } from './home-collection.js'
import { homeHubStationPets } from './home-hub.js'
import { editPet, petView } from './roster-draft.js'

// Free dispatch: the server staffs empty stations from idle home-hub pets.
// Precise dispatch (PetStationed) stays the player's explicit choice. The only
// difference on the wire is PetbaseInfo.station_lock, so free bindings are kept
// here and home-station-lock.js leaves them unlocked.
const list = (value) =>
    String(value ?? '')
        .split('|')
        .map(Number)

export const freeStations = (state) => state.home?.automation?.free ?? {}
export const isFreeStation = (state, build, guid) =>
    !!guid && String(guid) !== '0' && freeStations(state)[build] === String(guid)
export function clearProductionPetSlots(state, guid, now) {
    let cleared = false
    for (const build of state.home?.builds ?? [])
        if (build.station_pet_guid === guid) {
            build.station_pet_guid = '0'
            stopCollection(build, state, now)
            cleared = true
        }
    if (cleared) {
        const chosen = editPet(state, guid)
        if (chosen) chosen.station_lock = false
    }
}

export function markPreciseStation(state, build) {
    const free = freeStations(state)
    if (!Object.hasOwn(free, build)) return false
    const { [build]: _, ...rest } = free
    state.home.automation = { ...state.home.automation, free: rest }
    state.petRevision = (state.petRevision ?? 0) + 1
    return true
}

const unfinished = (state, build, now) =>
    (state.home.productionJobs?.[build.guid] ?? []).some((job) => completed(job, now) < job.count)
function station(tables, build) {
    return tables.find(
        build.build_type === 24 ? 'home_building_homecollection' : 'home_building_production',
        build.build_id,
    )
}
// ModuleStationInfo.TryGetPreviewCandidate: idle hub pet, fitting size, and the
// highest matching ability. GetPreviewPetGuid then prefers grade, then level,
// then the first pet in roster order.
function candidate(tables, state, row, idle) {
    const labor = list(row.laborType),
        sizes = list(row.petSize)
    let best = null
    for (const pet of idle) {
        const size = tables.find('pet_home_talent', pet.config_id)?.sizeType
        if (!sizes.includes(size)) continue
        const grade = Math.max(
            0,
            ...(pet.labor_infos ?? []).filter((info) => labor.includes(info.labor_id)).map((info) => info.labor_grade),
        )
        if (grade <= 0) continue
        if (!best || grade > best.grade || (grade === best.grade && pet.lv > best.pet.lv)) best = { pet, grade }
    }
    return best?.pet ?? null
}
export function reconcileFreeStations(tables, state, now, policy) {
    const home = state.home
    if (!home || !Array.isArray(home.builds)) return false
    const saved = home.automation?.free ?? {},
        free = {}
    let changed = false
    const release = (build, pet) => {
        if (build.build_type === 24) stopCollection(build, state, now)
        build.station_pet_guid = '0'
        const row = editPet(state, pet.guid)
        row.work_status = 7
        row.work_build = 0
        row.capacity_id = 0
        changed = true
    }
    const pets = () => petView(state) ?? []
    const byBuild = new Map(home.builds.map((build) => [build.guid, build]))
    for (const [key, guid] of Object.entries(saved)) {
        const build = byBuild.get(Number(key)),
            pet = pets().find((row) => row.guid === guid)
        // The player moved the pet, stored the building or dispatched precisely.
        if (
            !build?.locate ||
            String(build.station_pet_guid) !== guid ||
            pet?.work_build !== build.guid ||
            ![1, 2].includes(pet.work_status)
        )
            continue
        if (build.build_type !== 24 && !unfinished(state, build, now)) release(build, pet)
        else free[key] = guid
    }
    const vacant = home.builds
        .filter(
            (build) =>
                build.locate &&
                [1, 4].includes(build.status) &&
                policy.freeStation.types.includes(build.build_type) &&
                (!build.station_pet_guid || String(build.station_pet_guid) === '0') &&
                (build.build_type === 24 || unfinished(state, build, now)),
        )
        .sort((a, b) => (a.build_type === 24) - (b.build_type === 24) || a.guid - b.guid)
    if (vacant.length) {
        const hub = new Set(homeHubStationPets(state).map(String))
        let idle = pets().filter((pet) => pet.type === 1 && pet.work_status === 7 && hub.has(String(pet.guid)))
        for (const build of vacant) {
            if (!idle.length) break
            const row = station(tables, build)
            if (!row) continue
            const pet = candidate(tables, state, row, idle)
            if (!pet) continue
            const capacity = build.build_type === 24 ? row.petCapacity : row.petHomeAttribute
            ensure(
                Number.isSafeInteger(capacity) && capacity >= 0,
                'Invalid station ability configuration',
                ErrorCode.GameConfig,
            )
            const target = editPet(state, pet.guid)
            target.work_status = build.status === 4 ? 2 : 1
            target.work_build = build.guid
            target.capacity_id = capacity
            target.station_lock = false
            build.station_pet_guid = pet.guid
            free[build.guid] = pet.guid
            idle = idle.filter((other) => other.guid !== pet.guid)
            changed = true
        }
    }
    const keys = Object.keys(free)
    if (keys.length !== Object.keys(saved).length || keys.some((key) => free[key] !== saved[key])) {
        home.automation = { ...home.automation, free }
        changed = true
    }
    if (changed) {
        state.petRevision = (state.petRevision ?? 0) + 1
        state.homeRevision = (state.homeRevision ?? 0) + 1
    }
    return changed
}
