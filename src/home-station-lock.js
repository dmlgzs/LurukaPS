import { petView } from './roster-draft.js'
import { parsePetGuid } from './pet-guid.js'
import { isFreeStation } from './home-free-station.js'
import { farmWorkSlots } from './farm-work-context.js'

const indices = new WeakMap(),
    warned = new Set(),
    productionTypes = new Set([2, 8, 10, 12, 24])
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[home-station-lock] ' + JSON.stringify({ reason, action: 'preserve-unproven-legacy-flag' }))
    } catch {}
}
function index(tables, state) {
    const home = state.home,
        keys = [
            tables,
            state.petRevision,
            state.homeRevision,
            petView(state),
            home?.builds,
            home?.ranches,
            home?.automation?.free,
            home?.workStates?.managed,
        ],
        previous = indices.get(state)
    if (previous && keys.every((key, i) => key === previous.keys[i])) return previous
    const owned = new Map(),
        locked = new Set(),
        collecting = new Set(),
        duplicated = new Set(),
        proofs = new Set()
    try {
        const builds = home?.builds ?? [],
            ranches = Object.values(home?.ranches ?? {}),
            candidates = new Set([
                ...builds
                    .filter(
                        (build) =>
                            build?.locate && [1, 4].includes(build.status) && productionTypes.has(build.build_type),
                    )
                    .map((build) => String(build.station_pet_guid ?? '0')),
                ...ranches.map((ranch) => String(ranch?.harvest_pet ?? '0')),
            ])
        const farmSlots = []
        for (const build of builds) {
            if (build?.build_type !== 16 || !build.locate || build.status !== 1 || !build.auto_info) continue
            for (const [capacity, field] of farmWorkSlots) {
                const guid = String(build.auto_info[field] ?? '0')
                if (guid === '0') continue
                candidates.add(guid)
                farmSlots.push({ build, capacity, guid })
            }
        }
        candidates.delete('0')
        for (const pet of candidates.size ? (petView(state) ?? []) : []) {
            if (
                !pet ||
                !candidates.has(pet.guid) ||
                pet.type !== 1 ||
                pet.trial ||
                pet.trail ||
                pet.is_trial ||
                pet.abyss
            )
                continue
            let guid
            try {
                guid = parsePetGuid(pet.guid)
            } catch {
                diagnose('unproven-owned-pet-identity')
                continue
            }
            if (
                guid.type !== 2 ||
                guid.ownerId !== state.player?.basic_info?.id ||
                guid.guid !== pet.guid ||
                !tables.find('pet', pet.config_id)
            )
                continue
            if (owned.has(pet.guid) || duplicated.has(pet.guid)) {
                owned.delete(pet.guid)
                duplicated.add(pet.guid)
            } else owned.set(pet.guid, pet)
        }
        const add = (pet) => {
            if (proofs.has(pet.guid)) {
                locked.delete(pet.guid)
                duplicated.add(pet.guid)
                diagnose('conflicting-fixed-station-bindings')
            } else {
                proofs.add(pet.guid)
                if (!duplicated.has(pet.guid)) locked.add(pet.guid)
            }
        }
        for (const build of builds) {
            if (!build?.locate || ![1, 4].includes(build.status) || !productionTypes.has(build.build_type)) continue
            const pet = owned.get(String(build.station_pet_guid ?? '0'))
            if (!pet || ![1, 2].includes(pet.work_status) || pet.work_build !== build.guid) continue
            const station = tables.find(
                    build.build_type === 24 ? 'home_building_homecollection' : 'home_building_production',
                    build.build_id,
                ),
                capacity = build.build_type === 24 ? station?.petCapacity : station?.petHomeAttribute
            if (!Number.isSafeInteger(capacity) || capacity <= 0 || pet.capacity_id !== capacity) continue
            // A collection station remains at building status 1 even when its
            // clocks are running. The work ledger already checks the clocks.
            if (
                build.build_type === 24 &&
                pet.auto_state === 1 &&
                !pet.work_pause &&
                home.workStates?.managed?.[pet.guid] === 1
            )
                collecting.add(pet.guid)
            if (!isFreeStation(state, build.guid, pet.guid)) add(pet)
        }
        for (const { build, capacity, guid } of farmSlots) {
            const pet = owned.get(guid)
            if (pet?.work_status !== 5 || pet.work_build !== build.guid || pet.capacity_id !== capacity) continue
            const config = tables.find('home_building', build.build_id)
            if (
                config &&
                tables.get('home_building_group').some((row) => row.groupId === config.groupId && row.type === 16)
            )
                add(pet)
        }
        if (ranches.some((ranch) => owned.has(String(ranch?.harvest_pet ?? '0')))) {
            const capacity = Number(
                tables.get('game').find((row) => row.title === 'HOME_PET_RANCH_HARVEST_ATTRIBUTE')?.value,
            )
            for (const ranch of ranches) {
                const pet = owned.get(String(ranch?.harvest_pet ?? '0'))
                if (
                    pet &&
                    Number.isSafeInteger(capacity) &&
                    capacity > 0 &&
                    pet.work_status === 6 &&
                    pet.work_build === ranch.block_id &&
                    pet.capacity_id === capacity
                )
                    add(pet)
            }
        }
    } catch {
        // This is a projection, not another migration or home validator. Do
        // not hide assets or synthesize flags from an incomplete work source.
        owned.clear()
        locked.clear()
        collecting.clear()
        diagnose('fixed-station-source-unavailable')
    }
    const value = { keys, owned, locked, collecting }
    indices.set(state, value)
    return value
}
export function isPreciseStationLocked(tables, state, pet) {
    const source = index(tables, state),
        owned = source.owned.get(pet.guid)
    return (owned?.config_id === pet.config_id && source.locked.has(pet.guid)) || pet.station_lock === true
}
// First-time progress may use a corroborated current assignment, but cannot
// inherit the wire adapter's conservative fallback to an unknown legacy flag.
export function hasProvenPreciseStation(tables, state) {
    return index(tables, state).locked.size > 0
}
function needsWorkDefaults(pet) {
    return (
        pet.type === 1 &&
        (pet.work_status == null || pet.work_build == null || pet.capacity_id == null || pet.station_lock == null)
    )
}
// Current native PetData copies tag45 into stationLock, which drives the
// cancellation button and isStationLock AI blackboard. Keep one authority:
// existing explicit work bindings, rather than a second persisted true flag.
// The same row for an unchanged pet, so that its encoding is found again.
const presented = new WeakMap()
export function preciseStationPetPresentation(tables, state, payload) {
    const pets = payload?.pet_infos?.pets
    if (!Array.isArray(pets)) return payload
    const source = index(tables, state)
    if (!source.locked.size && !source.collecting.size && !pets.some(needsWorkDefaults)) return payload
    return {
        ...payload,
        pet_infos: {
            ...payload.pet_infos,
            pets: pets.map((pet) => {
                const owned = source.owned.get(pet.guid)
                const matched = owned?.config_id === pet.config_id
                const fixed = matched && source.locked.has(pet.guid)
                // PetData.IsWorking uses PSWST_HOME_WORK. Keep the persisted
                // assignment identity used by satiety and empty-work timers.
                const working = matched && pet.work_status === 1 && source.collecting.has(pet.guid)
                if (!working && !needsWorkDefaults(pet) && (!fixed || pet.station_lock === true)) return pet
                const station_lock = fixed || (pet.station_lock ?? false),
                    work_status = working ? 2 : (pet.work_status ?? 0),
                    known = presented.get(pet)
                if (known?.station_lock === station_lock && known.work_status === work_status) return known
                // Match hub withdrawal on the wire without rewriting legacy saves or clearing real assignments.
                const row = {
                    ...pet,
                    work_status,
                    work_build: pet.work_build ?? 0,
                    capacity_id: pet.capacity_id ?? 0,
                    station_lock,
                }
                if (Object.isFrozen(pet)) presented.set(pet, Object.freeze(row))
                return row
            }),
        },
    }
}
