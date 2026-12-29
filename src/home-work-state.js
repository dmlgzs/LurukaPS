import policy from '../configs/home-work-state-policy.json' with { type: 'json' }
import { parsePetGuid } from './pet-guid.js'
import { actorSlotsFor } from './roster-index.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { farmWorkSlots, matchesFarmWorker } from './farm-work-context.js'
import { homeBuildingGroup } from './home-building-availability.js'
import { matchesRanchHarvester } from './ranch.js'
import { collectionWorkerGrade } from './home-station-fit.js'
import { observeHomeEmptyWork } from './home-empty-work-progress.js'
import { createHash } from 'node:crypto'
import { editPet, hasPetDraft, petView } from './roster-draft.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    positive = (value) => Number.isSafeInteger(value) && value > 0,
    types = new Set([2, 8, 10, 12]),
    states = policy.states
ensure(
    policy.kind === 'LOCAL' &&
        policy.humanApproved === true &&
        states?.normal === 0 &&
        states.work === 1 &&
        states.pause === 3,
    'Malformed home work state policy',
    ErrorCode.GameConfig,
)

function productionState(state, build, pet, now) {
    const jobs = state.home.productionJobs?.[build.guid]
    if (!Array.isArray(jobs)) return states.normal
    for (const job of jobs) {
        if (!positive(job.count) || !positive(job.seconds)) return states.normal
        if (job.workEpoch !== undefined) {
            const entry = state.home.productionWork?.jobs?.[job.workEpoch]
            if (!entry || !Number.isSafeInteger(job.workCompleted)) return states.normal
            if (job.workCompleted >= job.count) continue
            if (entry.worker !== pet.guid) return states.normal
            if (job.workPaused === true && entry.paused === true) return states.pause
            const projection = job.workProjection
            return projection && projection.start_time <= now && projection.finish_time > now
                ? states.work
                : states.normal
        }
        if (!Number.isSafeInteger(job.start)) return states.normal
        const end = job.start + job.count * job.seconds
        if (!Number.isSafeInteger(end)) return states.normal
        if (end <= now) continue
        if (job.start > now) return states.normal
        return pet.work_pause || pet.canteen_id ? states.pause : states.work
    }
    return states.normal
}

function collectionState(tables, state, build, pet) {
    if (pet.work_pause) return states.pause
    const job = state.home.collectionProduction?.[build.guid]
    if (job?.pet !== pet.guid || !Array.isArray(job.clocks) || !job.clocks.length) return states.normal
    if (
        !job.clocks.every(
            (clock) =>
                positive(clock.seconds) &&
                Number.isFinite(clock.next) &&
                clock.next > 0 &&
                tables.find('products_collection', clock.product),
        )
    )
        return states.normal
    return job.blocked === true ? states.pause : states.work
}

// This is a derived wire field, not an AI scheduler or a source of rewards.
// Call only inside the existing login/home/pet transaction after job clocks
// settle. There is no per-pet timer or extra database write.
export function refreshHomeWorkState(tables, state, now, connectionKey) {
    if (!policy.enabled || !state.home || !Array.isArray(petView(state))) return false
    const ledger = state.home.workStates
    if (ledger !== undefined && (!object(ledger) || ledger.version !== 1 || !object(ledger.managed))) return false
    const previous = ledger?.managed ?? {},
        nextManaged = {},
        tracked = (value) => [0, 1, 3].includes(value)
    const owned = new Map(),
        duplicate = new Set(),
        offers = new Map(),
        intervals = new Map(),
        builds = state.home.builds ?? [],
        byBuild = new Map(builds.map((build) => [build.guid, build]))
    // Bindings nominate candidates. Previously managed rows must also
    // be revisited so a removed assignment clears its owned state.
    const ids = new Set(Object.keys(previous))
    const add = (id) => {
        if (id && id !== '0') ids.add(String(id))
    }
    for (const build of builds) {
        add(build.station_pet_guid)
        if (build.auto_info) for (const slot of farmWorkSlots.values()) add(build.auto_info[slot])
    }
    const ranches = Object.values(state.home.ranches ?? {})
    for (const ranch of ranches) {
        for (const slot of ranch.product_pets ?? []) add(slot.pet_guid)
        add(ranch.harvest_pet)
    }
    let pets = petView(state)
    const candidates = actorSlotsFor(pets, ids)
    for (const index of candidates) {
        const pet = pets[index]
        if (pet.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss) continue
        let identity
        try {
            identity = parsePetGuid(pet.guid)
        } catch {
            continue
        }
        if (
            identity.type !== 2 ||
            identity.ownerId !== state.player?.basic_info?.id ||
            identity.guid !== pet.guid ||
            !tables.find('pet', pet.config_id)
        )
            continue
        if (owned.has(pet.guid) || duplicate.has(pet.guid)) {
            owned.delete(pet.guid)
            duplicate.add(pet.guid)
        } else owned.set(pet.guid, pet)
    }
    const offer = (pet, value, interval = {}) => {
        // Conflicting legacy bindings cannot establish any current interval.
        offers.set(pet.guid, offers.has(pet.guid) ? null : value)
        intervals.set(pet.guid, interval)
    }
    for (const build of builds) {
        if (!build.locate || ![1, 4].includes(build.status)) continue
        if (types.has(build.build_type) || build.build_type === 24) {
            const pet = owned.get(String(build.station_pet_guid ?? '0')),
                collection = build.build_type === 24,
                station = tables.find(
                    collection ? 'home_building_homecollection' : 'home_building_production',
                    build.build_id,
                ),
                capacity = collection ? station?.petCapacity : station?.petHomeAttribute
            if (
                !pet ||
                ![1, 2].includes(pet.work_status) ||
                pet.work_build !== build.guid ||
                !positive(capacity) ||
                pet.capacity_id !== capacity ||
                (collection && !collectionWorkerGrade(tables, station, build, pet))
            )
                continue
            const jobs = state.home.productionJobs?.[build.guid] ?? [],
                job =
                    jobs.find((j) =>
                        j.workEpoch !== undefined ? j.workCompleted < j.count : j.start + j.count * j.seconds > now,
                    ) ?? jobs.at(-1),
                interval = collection
                    ? { from: state.home.collectionProduction?.[build.guid]?.started }
                    : {
                          from: job?.start,
                          until: job?.workProjection?.total_finish_time ?? (job && job.start + job.count * job.seconds),
                      }
            offer(
                pet,
                collection ? collectionState(tables, state, build, pet) : productionState(state, build, pet, now),
                interval,
            )
        } else if (build.build_type === 16) {
            const definition = tables.find('home_building', build.build_id),
                group = definition && homeBuildingGroup(tables, definition.groupId)
            if (group?.type !== 16) continue
            for (const [capacity, slot] of farmWorkSlots) {
                const pet = owned.get(build.auto_info?.[slot])
                if (!matchesFarmWorker(tables, build, capacity, pet)) continue
                const target = slot === 'water_pet' ? byBuild.get(build.auto_info.water_target) : null
                const automation = state.home.automation,
                    labor = automation?.labor?.[pet.guid]
                // The farm duty survives individual actions. A client-only
                // water action still requires a live connection without it.
                if (
                    automation?.emptyMode === 'tired-farm-and-collection' &&
                    labor?.key === `5:${build.guid}:${capacity}`
                ) {
                    offer(pet, pet.work_pause || labor.paused ? states.pause : states.work)
                    continue
                }
                // WaterStart/WaterFinish is a client-owned action, unlike the
                // durable production clocks. It cannot bridge a disconnected client.
                offer(pet, target?.crop_info?.water_pet === pet.guid ? states.work : states.normal, {
                    clientAction: true,
                })
            }
        }
    }
    for (const ranch of ranches) {
        for (const slot of ranch.product_pets ?? []) {
            const pet = owned.get(slot.pet_guid)
            if (
                !pet ||
                pet.work_status !== 6 ||
                pet.work_build !== ranch.block_id ||
                !Array.isArray(slot.drop_times) ||
                !slot.drop_times.length
            )
                continue
            const definition = tables.find('pet_home_talent', pet.config_id),
                drops = new Set(
                    String(definition?.farmProducts ?? '')
                        .split('|')
                        .map(Number),
                )
            if (
                !slot.drop_times.every(
                    (clock) =>
                        positive(clock.time) &&
                        positive(clock.seconds) &&
                        drops.has(clock.drop_id) &&
                        tables.find('home_drop', clock.drop_id),
                )
            )
                continue
            offer(pet, states.work, { ranchStart: 0 })
        }
        const pet = owned.get(ranch.harvest_pet)
        if (matchesRanchHarvester(tables, ranch, pet))
            offer(pet, states.normal, { ranchStart: positive(pet.work_start_time) ? pet.work_start_time : now })
    }
    const workers = [],
        trackedRoster = hasPetDraft(state)
    let changed = false
    for (const index of candidates) {
        const pet = pets[index],
            saved = previous[pet.guid],
            managed = tracked(saved) && pet.auto_state === saved,
            offered = offers.get(pet.guid),
            value = offered === null || offered === undefined ? undefined : offered
        // Unknown existing animation/state flags are not owned by this leaf.
        if (!managed && pet.auto_state !== undefined && pet.auto_state !== 0) continue
        if (value === undefined && !managed) continue
        const next = value ?? states.normal,
            keep = value !== undefined
        if (keep) nextManaged[pet.guid] = next
        if (keep && owned.has(pet.guid)) {
            const automation = state.home.automation
            const timed = automation?.emptyMode === 'tired-farm-and-collection' && automation.labor?.[pet.guid]
            const interval = intervals.get(pet.guid) ?? {},
                scope =
                    interval.clientAction && typeof connectionKey === 'string' && connectionKey
                        ? ':' + createHash('sha256').update(connectionKey).digest('hex')
                        : ''
            workers.push({
                pet,
                key: `${pet.work_status}:${pet.work_build}:${pet.capacity_id}${scope}`,
                // A wire value of zero may still hide a positive fraction.
                active: next === states.work && (!interval.clientAction || !!scope) && (!timed || !!timed.emptySince),
                ...interval,
            })
        }
        // Older saves can have an empty harvest time or a crafting timestamp
        // left on a producer. Only an unambiguous current binding owns it.
        let workStart = keep && pet.work_status === 6 ? intervals.get(pet.guid)?.ranchStart : undefined
        if (keep && [1, 2, 5].includes(pet.work_status)) {
            const record = state.home.automation?.labor?.[pet.guid]
            if (record?.key === `${pet.work_status}:${pet.work_build}:${pet.capacity_id}` && positive(record.displayAt))
                workStart = record.displayAt
        } else if (!keep && managed && [0, 7].includes(pet.work_status) && pet.work_start_time) workStart = 0
        if (pet.auto_state === next && (workStart === undefined || workStart === pet.work_start_time)) continue
        let draft
        if (trackedRoster) draft = editPet(state, pet.guid, index)
        else {
            if (!changed) pets = [...pets]
            draft = pets[index] = { ...pet }
        }
        draft.auto_state = next
        if (workStart !== undefined) draft.work_start_time = workStart
        changed = true
    }
    const ledgerChanged =
        Object.keys(previous).length !== Object.keys(nextManaged).length ||
        Object.entries(nextManaged).some(([id, value]) => previous[id] !== value)
    if (ledgerChanged) state.home = { ...state.home, workStates: { version: 1, managed: nextManaged } }
    if (changed || ledgerChanged) {
        if (!trackedRoster) state.pets = pets
        state.petRevision = (state.petRevision ?? 0) + 1
    }
    const emptyChanged = observeHomeEmptyWork(tables, state, now, workers)
    return changed || ledgerChanged || emptyChanged
}
