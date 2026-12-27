import { editPet, petByGuid, petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { endMountActionLifecycle } from './mount-action-lifecycle.js'
import { ErrorCode } from './error-codes.js'
import { randomInt } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { ownedVehicle } from './vehicles.js'
import { petModelEligibility, requirePetModel } from './pet-model-eligibility.js'
import { isNormalStarterProfile } from './starter-profile.js'

const config = (tables, mount) => tables.find(mount.conf_id ? 'vehicle' : 'mount', mount.conf_id ?? mount.config_id)
export function mountMoveTypes(tables, mount) {
    return String(config(tables, mount)?.moveType ?? '')
        .split('|')
        .map(Number)
}
export function mountCanFly(tables, mount) {
    return mountMoveTypes(tables, mount).some((type) => [2, 5, 6].includes(type))
}
// 9117 establishes a live ride before the movement mode arrives. The last
// wheel selection survives a dismount and cannot identify an active rider.
export function isRidingPet(state, guid) {
    return state.world?.status === 1 && String(state.world.mount) === guid
}
// MountUtil.CheckCanMountSwitchToStatusByConfigId uses the exact movement
// mode. A glider can fill the flight wheel slot without supporting FLY.
export function acceptsMountStatus(tables, state, status) {
    const guid = state.world.mount
    const mount = petByGuid(state, guid) ?? findActor(state.vehicles ?? [], guid)
    return !!mount && mountMoveTypes(tables, mount).includes(status)
}
export function ownedMountSaddles(tables, state) {
    // New normal accounts unlock through actual rewards. Preserve explicit
    // ownership, and the old all-open contract for unversioned/sandbox saves.
    return state.mountSaddles ?? (isNormalStarterProfile(state) ? [] : tables.get('mount_saddle').map((row) => row.id))
}
function permanentMountPet(pet) {
    return !pet.trail && !pet.trial && !pet.is_trial && !pet.abyss && pet.type !== 2
}
// The food page reads saved slots from SyncMountRouletteData, including
// legacy workers. This does not admit the pet to ride or change its job.
export function isWheelPet(tables, pet) {
    const pos = pet.roulette_pos
    return (
        Number.isInteger(pos) && pos >= 1 && pos <= 8 && permanentMountPet(pet) && !!tables.find('mount', pet.config_id)
    )
}
// The edit page resolves mount.unlock, not the pet's own configuration ID.
// Check before transferring workers: a rejected selection must leave the job intact.
export function requireWheelPet(tables, state, pet) {
    const row = tables.find('mount', pet.config_id)
    ensure(row, 'Pet has no mount configuration', ErrorCode.PetIsNotMount)
    ensure(permanentMountPet(pet), 'Temporary pet cannot enter the permanent wheel', ErrorCode.PetNotMount)
    requirePetModel(tables, pet)
    ensure(tables.find('mount_saddle', row.unlock), 'Missing saddle configuration', ErrorCode.MountSaddleConfNotFound)
    ensure(ownedMountSaddles(tables, state).includes(row.unlock), 'Saddle is not unlocked', ErrorCode.InvalidLogic)
}

export function requireWheelSlotEditable(state, occupant) {
    ensure(!occupant || !isRidingPet(state, occupant.guid), 'Cannot remove the current ride', ErrorCode.IsInMountStatus)
}
export function availablePetMount(tables, state, pet) {
    const row = tables.find('mount', pet.config_id)
    return !!(
        row &&
        !pet.work_status &&
        permanentMountPet(pet) &&
        tables.find('mount_saddle', row.unlock) &&
        ownedMountSaddles(tables, state).includes(row.unlock) &&
        petModelEligibility(tables, pet.config_id).eligible
    )
}

// Current GetNextFlyableMountID requires both a remembered GUID and wheel
// membership (or falls back to another flyable wheel member). Never evict a
// player's occupied slot or replace a still-valid choice when granting items.
export function initializeFlightMount(tables, state, newlyUnlocked) {
    let selected = flightCandidate(tables, state, wheelCandidates(tables, state))
    if (selected && selected.guid === state.mountLastFlyRideId) return false
    if (!selected) {
        // Only the one-time login migration can select an old, off-wheel pet.
        const pet =
                newlyUnlocked ??
                petView(state).find((pet) => availablePetMount(tables, state, pet) && mountCanFly(tables, pet)),
            used = new Set(petView(state).map((pet) => pet.roulette_pos)),
            free = Array.from({ length: 8 }, (_, index) => index + 1).find((pos) => !used.has(pos))
        if (!pet || !free) return false
        editPet(state, pet.guid).roulette_pos = free
        state.petRevision = (state.petRevision ?? 0) + 1
        selected = pet
    }
    state.mountLastFlyRideId = selected.guid
    repairMountSelection(tables, state)
    return true
}

// New pets and newly rideable evolutions are already known to the caller.
// Only a saddle grant can unlock other pets with unchanged identities.
export function applyMountUnlocks(tables, state, gained, previousSaddles) {
    const byConfig = new Map()
    let firstFlyable
    let candidates = gained
    if (previousSaddles) {
        const fresh = new Set(gained.map((pet) => pet.guid))
        const oldSaddles = new Set(previousSaddles)
        candidates = petView(state).filter((pet) => {
            const mount = tables.find('mount', pet.config_id)
            return mount && (fresh.has(pet.guid) || !oldSaddles.has(mount.unlock))
        })
    }
    for (const pet of candidates) {
        if (!availablePetMount(tables, state, pet)) continue
        if (!firstFlyable && mountCanFly(tables, pet)) firstFlyable = pet
        const ids = byConfig.get(pet.config_id) ?? []
        ids.push(pet.guid)
        byConfig.set(pet.config_id, ids)
    }
    if (firstFlyable) initializeFlightMount(tables, state, firstFlyable)
    return [...byConfig].map(([pet_id, pet_guids]) => ({ pet_id, pet_guids }))
}

export function recordMountChoice(tables, state, mount) {
    const changed =
        state.mountLastRideId !== mount.guid || (mountCanFly(tables, mount) && state.mountLastFlyRideId !== mount.guid)
    state.mountLastRideId = mount.guid
    if (mountCanFly(tables, mount)) state.mountLastFlyRideId = mount.guid
    return changed
}

export function ownedMount(tables, state, id) {
    const mount = petByGuid(state, String(id))
    if (!mount) return { mount: ownedVehicle(tables, state, id), vehicle: true }
    ensure(!mount.work_status, 'Stationed pet cannot be mounted')
    ensure(tables.find('mount', mount.config_id), 'Pet is not a mount', ErrorCode.PetIsNotMount)
    return { mount, vehicle: false }
}

// Fixed-speed mounts use the neutral multiplier. A customized specimen
// can still supply its own explicit mountSpeed after construction.
export function initialMountSpeed(tables, mount, rng) {
    return mount.isFixedspeed === 1 ? 10000 : randomMountSpeed(tables, rng)
}
export function randomMountSpeed(tables, rng = randomInt) {
    const rows = tables.get('mount_speed'),
        total = rows.reduce((sum, row) => sum + row.weight, 0)
    ensure(
        Number.isSafeInteger(total) &&
            total > 0 &&
            rows.every(
                (row) =>
                    Number.isInteger(row.weight) &&
                    row.weight > 0 &&
                    Number.isInteger(row.min) &&
                    Number.isInteger(row.max) &&
                    row.min > 0 &&
                    row.min <= row.max,
            ),
        'Invalid mount-speed distribution',
        ErrorCode.GameConfig,
    )
    let draw = rng(total)
    for (const row of rows) {
        draw -= row.weight
        if (draw < 0) return rng(row.min, row.max + 1)
    }
    throw Error('Mount-speed distribution selection failed')
}
export function mountCandidates(tables, state) {
    return petView(state)
        .filter((p) => p.roulette_pos > 0 && availablePetMount(tables, state, p))
        .sort((a, b) => a.roulette_pos - b.roulette_pos || a.config_id - b.config_id)
}
function wheelCandidates(tables, state) {
    return [
        ...mountCandidates(tables, state),
        ...(state.vehicles ?? [])
            .filter((vehicle) => vehicle.roulette_pos > 0 && tables.find('vehicle', vehicle.conf_id))
            .sort((a, b) => a.roulette_pos - b.roulette_pos),
    ]
}

// GetNextFlyableMountID keeps a valid choice, then checks the previous
// wheel in slot order before trying the other wheel. Area bans are local.
function flightCandidate(tables, state, candidates) {
    const last = state.mountLastFlyRideId
    const previous = candidates.find((mount) => mount.guid === last)
    if (previous && mountCanFly(tables, previous)) return previous
    if (state.vehicles?.some((vehicle) => vehicle.guid === last)) {
        const replacement = candidates.find((mount) => mount.conf_id && mountCanFly(tables, mount))
        if (replacement) return replacement
    }
    return candidates.find((mount) => mountCanFly(tables, mount))
}

export function repairMountSelection(tables, state) {
    const candidates = wheelCandidates(tables, state)
    const fly = flightCandidate(tables, state, candidates)
    const flyId = fly?.guid ?? '0'
    // An absent flight selection already projects to zero in 6565. Persist
    // the canonical default without reporting a wheel change to the client.
    const changed = (state.mountLastFlyRideId ?? '0') !== flyId
    if (state.mountLastFlyRideId !== flyId) state.mountLastFlyRideId = flyId
    if (candidates.some((p) => p.guid === state.mountRideId)) return changed
    // Prefer the first ordinary mount for a short press; gliders use move type 5.
    const next =
        candidates.find(
            (p) => tables.find(p.conf_id ? 'vehicle' : 'mount', p.conf_id ?? p.config_id)?.defaultMoveType !== 5,
        ) ?? candidates[0]
    const id = next?.guid ?? '0'
    if (state.mountRideId === id) return changed
    state.mountRideId = id
    return true
}
// A ride changes the selection, not the set of unlocked saddles. Login and
// actual saddle grants still publish the complete ownership list.
export function mountSelection(state) {
    return {
        ride_id: state.mountRideId ?? '0',
        last_fly_ride_id: state.mountLastFlyRideId ?? '0',
        last_ride_id: state.mountLastRideId ?? state.mountRideId ?? '0',
    }
}
export function mountPayload(tables, state) {
    return { ...mountSelection(state), mount_saddlerys: ownedMountSaddles(tables, state) }
}

// Active riding is scene-local. The selected roulette mount remains available.
export function clearSceneMount(state, previousMapId = state.world.map_id) {
    delete state.mountNoFoodRuntime
    const world = state.world
    endMountActionLifecycle(state, previousMapId)
    const changed = world.status === 1 || (world.mount && world.mount !== '0') || !!world.mount_status
    if (world.status === 1) {
        world.status = 0
        world.status_arg = '0'
    }
    world.mount = '0'
    world.mount_status = 0
    delete world.pendingMountExit
    delete world.lastMountMetadata
    return !!changed
}
