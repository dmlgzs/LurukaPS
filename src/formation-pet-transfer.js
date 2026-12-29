import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { ensurePetNotInKiboTour } from './kibo-tour-ledger.js'
import { clearProductionPetSlots } from './handlers/production-workers.js'
import { clearFarmPetSlots } from './handlers/farm-workers.js'
import { clearRanchPetSlots } from './ranch.js'

import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { homeWorkerIds, requireFarmCaughtUp } from './home-worker-bindings.js'

function checkTransfer(state, chosen, workError) {
    ensurePetNotInKiboTour(state, chosen.guid)
    const status = chosen.work_status ?? 0
    ensure(
        [status, chosen.work_build ?? 0, chosen.capacity_id ?? 0].every(
            (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
        ),
        'Saved pet work role is malformed',
        ErrorCode.GameConfig,
    )
    ensure([0, 1, 2, 5, 6, 7].includes(status), 'Pet work role cannot be transferred', workError)
}

// Before opening any mutable building or ranch, check all selected pets in
// one read pass. Missing pet-side flags do not prove a slot is unused.
export function prepareFormationPets(c, pets, workError = ErrorCode.PetIsWorking) {
    if (!pets.length) return
    const state = c.state,
        home = readDraftBranch(state, 'home')
    const stationed = readDraftField(home, 'stationPets') ?? []
    ensure(
        Array.isArray(stationed) && Array.isArray(readDraftField(home, 'builds') ?? []),
        'Saved home worker references are malformed',
        ErrorCode.GameConfig,
    )
    const selected = new Set()
    for (const pet of pets) {
        checkTransfer(state, pet, workError)
        // This is the concrete transfer list after resolving saved team slots.
        // Editing a reserve without activating it never reaches this step.
        if (pet.work_status === 5) requireFarmCaughtUp(state, c.homeAutomationPolicy)
        selected.add(pet.guid)
    }
    const jobs = new Set()
    for (const id of homeWorkerIds(state, { includeWaterAnimation: true })) if (selected.has(id)) jobs.add(id)
    if (stationed.some((id) => selected.has(id))) state.home.stationPets = stationed.filter((id) => !selected.has(id))
    let changed = false
    for (const chosen of pets) {
        if (jobs.has(chosen.guid)) {
            clearProductionPetSlots(state, chosen.guid, c.now)
            clearFarmPetSlots(state, chosen.guid)
            clearRanchPetSlots(state, chosen.guid)
        } else if (
            !chosen.work_status &&
            !chosen.work_build &&
            !chosen.capacity_id &&
            !chosen.station_lock &&
            !stationed.includes(chosen.guid)
        )
            continue
        chosen.work_status = 0
        chosen.work_build = 0
        chosen.capacity_id = 0
        chosen.station_lock = false
        changed = true
    }
    if (changed) {
        state.homeRevision = (state.homeRevision ?? 0) + 1
        state.petRevision = (state.petRevision ?? 0) + 1
    }
}
