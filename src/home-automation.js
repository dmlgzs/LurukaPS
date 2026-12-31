import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { petView } from './roster-draft.js'
import { requireFarmCaughtUp } from './home-worker-bindings.js'
import { actorReader } from './roster-index.js'
import { homeConstant } from './home-buffs.js'
import { advanceFarm, farmHasWorkers, nextFarmAction } from './farm-automation.js'
import { settleCollections, retimeCollections } from './home-collection.js'
import { retimeRanches, settleRanches } from './ranch.js'
import { harvestDueFloor, storeRanchDropsInBackground } from './ranch-claims.js'
import { reconcileFreeStations } from './home-free-station.js'
import {
    chargeLabor,
    finishLaborDish,
    laborEvent,
    laborWorkers,
    resumeLabor,
    settleLaborHunger,
} from './home-labor-satiety.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

export function validateHomeAutomationPolicy(policy) {
    if (!policy?.enabled) return undefined
    const clock = policy.satiety?.displayClock
    ensure(
        policy.schemaVersion === 1 &&
            policy.origin === 'LOCAL' &&
            policy.requestedByUser === true &&
            (!policy.satiety?.onlineDishSeconds || policy.satiety.onlineDishSeconds === 1) &&
            (policy.satiety?.refillAt === 'HOME_PET_SATIETY_RESTORE_BOUNDARY' ||
                (policy.satiety?.refillAt === 'PET_HOME_TIRED_SATIETY' && policy.satiety.earlyMealApproved === true)) &&
            (!clock ||
                (clock.origin === 'LOCAL' &&
                    clock.userApproved === true &&
                    clock.basis === 'whole-capacity-period' &&
                    clock.resume === 'restart' &&
                    clock.savings === 'billing-only')) &&
            (policy.satiety?.empty === 'pause-until-food' ||
                (policy.satiety?.empty === 'tired-farm-and-collection' &&
                    policy.satiety.emptyPolicyApproved === true)) &&
            Array.isArray(policy.freeStation?.types) &&
            policy.freeStation.types.every((type) => [2, 8, 10, 12, 24].includes(type)) &&
            Number.isSafeInteger(policy.farm?.maxActionsPerPass) &&
            policy.farm.maxActionsPerPass > 0 &&
            policy.farm.fruitTrees?.userApproved === true &&
            policy.farm.fruitTrees.workerActions === 'water-harvest-store-repeat' &&
            policy.farm.fruitTrees.activation === 'first-observed-no-prior-cycles' &&
            policy.farm.fruitTrees.droughtPenalty === false &&
            Number.isSafeInteger(policy.farm.settleSeconds) &&
            policy.farm.settleSeconds > 0,
        'Invalid home automation policy',
        ErrorCode.GameConfig,
    )
    return policy
}
const inHome = (tables, state) => readDraftBranch(state, 'world')?.map_id === homeConstant(tables, 'HOME_ID')

// A remote edit changes the workers, seeds or food available to the next
// action. Settle the previous inputs even inside the normal batching window.
const farmBoundaries = new Set([
    'CSProtoChoseAutoWorkPet',
    'CSProtoQuickOperateSeedStore',
    'CSProtoOperateSeedStorehouse',
    'CSProtoExchangeSeedLoc',
    'CSProtoHomeFieldOptionSet',
    'CSProtoGetAutoWorkCropReward',
    'CSProtoFieldPlant',
    'CSProtoFieldWater',
    'CSProtoFieldHarvest',
    'CSProtoFieldHarvestList',
    'CSProtoFieldOpen',
    'CSProtoFieldClose',
    'CSProtoFieldUnplant',
    'CSProtoFieldReplant',
])
// The visible integer can stay unchanged for minutes. Settle the exact work
// fraction before a handler detaches a worker or changes the cost of that work.
const laborBoundaries = new Set([
    'CSProtoRanchSetPetOption',
    'CSProtoChoseAutoWorkPet',
    'CSProtoPetStationed',
    'CSProtoPetStationInHomeHub',
    'CSProtoPetSetRoulettePos',
    'CSProtoQuickChangeGroupInfo',
    'CSProtoSwitchWorldGroup',
    'CSProtoWearPet',
    'CSProtoHomeTechnologyLevelUp',
])
export function homeAutomationBoundary(name, state, now, clientDriven) {
    const farmEdit = farmBoundaries.has(name)
    // Canteen changes already carry a separate arrival time during catch-up.
    const remoteMeal = !clientDriven && name === 'CSProtoAddPetFood'
    const laborEdit = laborBoundaries.has(name)
    if (!farmEdit && !laborEdit && !remoteMeal) return false
    const saved = readDraftField(readDraftBranch(state, 'home'), 'automation')
    // A home login may still owe a slice of work, including actions at
    // the cursor itself. Settle it before applying the client's new inputs.
    if ((farmEdit || laborEdit) && saved?.farm?.behind) return true
    if (!clientDriven && (farmEdit || remoteMeal) && (!saved?.farm || saved.farm.from < now)) return true
    return laborEdit && Object.values(saved?.labor ?? {}).some((worker) => !worker.paused && worker.from < now)
}

// Check after one bounded pass. A request may finish the last slice,
// but cannot change the inputs of earlier work still due on the timer.
export function requireFarmEditReady(name, request, state, policy) {
    if (!policy?.farm.busyOnPendingEdits) return
    const movesWorker =
        name === 'CSProtoPetStationed' ||
        name === 'CSProtoRanchSetPetOption' ||
        (name === 'CSProtoPetStationInHomeHub' && request.type === 1)
    if (!farmBoundaries.has(name) && !movesWorker) return
    requireFarmCaughtUp(state, policy, movesWorker ? (request.pet_guid ?? '0') : undefined)
}

export function farmDepartureDue(tables, state, now, policy) {
    if (!policy || !inHome(tables, state)) return false
    const saved = state.home?.automation
    return !!saved?.version && !saved.farm.behind && saved.farm.from < now && farmHasWorkers(tables, state)
}
export function checkpointFarmDeparture(state, now) {
    const saved = state.home.automation
    // Feeding remains on the independent labor clocks. Never move those
    // clocks forward without charging the time the worker spent on duty.
    state.home.automation = { ...saved, farm: { from: now, next: {} } }
}

// state.home.automation = { version, nextAt, farm: { from, next, driven },
//   labor: { [pet]: { key, from, paused, emptySince?, displayAt? } }, free: { [build]: pet } }
function ledger(state, now) {
    const saved = state.home.automation
    if (!saved?.version)
        return {
            version: 1,
            nextAt: null,
            treeFrom: now,
            farm: { from: now, next: {} },
            labor: {},
            free: saved?.free ?? {},
        }
    ensure(
        saved.version === 1 &&
            uint(saved.farm?.from) &&
            (saved.farm.backgroundUntil === undefined ||
                (uint(saved.farm.backgroundUntil) && saved.farm.backgroundUntil >= saved.farm.from)) &&
            (saved.treeFrom === undefined || uint(saved.treeFrom)) &&
            saved.labor &&
            typeof saved.labor === 'object',
        'Malformed home automation ledger',
        ErrorCode.GameConfig,
    )
    return {
        ...saved,
        // A pre-upgrade annual farm cursor is not proof of past tree work.
        treeFrom: saved.treeFrom ?? now,
        farm: { ...saved.farm, next: { ...saved.farm.next } },
        labor: Object.fromEntries(
            Object.entries(saved.labor).map(([guid, row]) => {
                ensure(
                    row.emptySince === undefined ||
                        (uint(row.emptySince) && row.emptySince > 0 && row.emptySince <= row.from),
                    'Invalid empty labor interval',
                    ErrorCode.GameConfig,
                )
                if (row.meal) {
                    const { buildGuid, foodId, start, finish, gain } = row.meal
                    ensure(
                        [buildGuid, foodId, gain, finish].every((x) => uint(x) && x > 0) &&
                            uint(start) &&
                            finish === start + 1,
                        'Invalid worker meal',
                        ErrorCode.GameConfig,
                    )
                }
                return [guid, { ...row }]
            }),
        ),
    }
}
export function homeAutomationDue(state, now, policy) {
    if (!policy) return false
    const home = readDraftBranch(state, 'home'),
        saved = home && readDraftField(home, 'automation')
    return !!saved?.version && saved.nextAt !== null && now >= saved.nextAt
}
function satietySignature(state, guids, lookup = actorReader(petView(state))) {
    if (!guids.length) return ''
    return guids
        .map((guid) => {
            const pet = lookup(guid)
            return pet ? `${guid}:${pet.satiety_val}:${pet.canteen_id ?? 0}:${!!pet.work_pause}` : ''
        })
        .join()
}

// Plays all timed home work forward to `now`: satiety events in time order, with
// collections, ranches and background farming settled up to each of them, so a
// worker changes speed or stops at the actual boundary.
export function settleHomeAutomation(
    tables,
    state,
    now,
    rng,
    policy,
    { clientDriven = false, meals, beforeMeal, afterRestock, onlineFrom = Infinity } = {},
) {
    if (!policy || !state.home?.builds) return { changed: false, homeChanged: false, petChanged: false }
    const next = ledger(state, now),
        homeRevision = state.homeRevision ?? 0,
        treeRevision = readDraftField(state.home, 'treePlantProgress')?.revision,
        laborIds = Object.keys(next.labor),
        before = satietySignature(state, laborIds)
    // A meal boundary can finish only part of a saved backlog. Keep its
    // original handoff time independent of each intermediate advance.
    const backgroundUntil = clientDriven ? Math.min(next.farm.backgroundUntil ?? now, now) : now
    let background = !clientDriven || !!next.farm.behind
    let actions = 0
    const farmTo = (at) => {
        if (!background) return
        at = Math.min(at, backgroundUntil)
        if (at < next.farm.from || (!next.farm.behind && at === next.farm.from)) return
        const result = advanceFarm(
            tables,
            state,
            next.farm,
            at,
            rng,
            policy.farm.maxActionsPerPass - actions,
            next.treeFrom,
        )
        next.farm = { ...result.ledger, ...(result.limited ? { behind: true, backgroundUntil } : {}) }
        next.farmAt = result.nextAt
        actions += result.actions
        if (result.actions) state.homeRevision = (state.homeRevision ?? 0) + 1
    }
    const pickup = (ranch, at) => harvestDueFloor(tables, state, ranch, next.labor, at)
    let stoppedAt
    const settleTo = (at) => {
        farmTo(at)
        if (next.farm.behind && at >= next.farm.from) at = stoppedAt = next.farm.from
        if (background && at > backgroundUntil) {
            // Only pre-login drops are eligible for remote automatic pickup.
            settleRanches(tables, state, backgroundUntil, rng, pickup)
            storeRanchDropsInBackground(tables, state, backgroundUntil)
            background = false
        }
        settleRanches(tables, state, at, rng, background ? pickup : undefined)
        settleCollections(tables, state, at, rng)
        if (background) storeRanchDropsInBackground(tables, state, at)
    }
    delete next.farmAt
    // Workers sharing a deadline use the same pre-meal production interval.
    // Keep duty order within the batch: later workers see the remaining food.
    const due = []
    for (let guard = 0; guard < 100000; guard++) {
        due.length = 0
        const arrival = next.foodArrivals?.[0]?.at
        let first = arrival <= now ? arrival : Infinity
        for (const [guid, worker] of laborWorkers(tables, state)) {
            const record = next.labor[guid]
            if (record?.key !== worker.key) continue
            const at = laborEvent(tables, state, record, worker, next.refillAt)
            if (at === null || at > now || at > first) continue
            if (at < first) {
                first = at
                due.length = 0
            }
            due.push(guid)
        }
        const restock = arrival === first
        if (!due.length && !restock) break
        settleTo(first)
        if (stoppedAt !== undefined) break
        // Queue settlement may replace the home and pet rows. Re-read them
        // once for the entire group sharing this timed meal.
        beforeMeal?.(first, restock)
        if (restock) {
            // Settle with the old inventory before making this batch visible
            // to paused work. Remove its marker in the same transaction.
            const later = next.foodArrivals.filter((row) => row.at > first)
            const automation = { ...state.home.automation }
            if (later.length) automation.foodArrivals = next.foodArrivals = later
            else {
                delete automation.foodArrivals
                delete next.foodArrivals
            }
            state.home.automation = automation
        }
        // Settlement can fill a warehouse before its worker needs a meal.
        const workers = laborWorkers(tables, state)
        let ranchChanged = false,
            collectionChanged = false
        for (const guid of restock ? workers.keys() : due) {
            const record = next.labor[guid],
                worker = workers.get(guid)
            if (!worker || worker.key !== record?.key || record.from > first) continue
            chargeLabor(state, record, worker, first)
            if (worker.until !== null) {
                finishLaborDish(tables, state, record, guid)
                continue
            }
            const duration = first >= onlineFrom && !next.farm.behind ? policy.satiety.onlineDishSeconds : 0
            settleLaborHunger(tables, state, record, worker, next.emptyMode, first, next.refillAt, meals, duration)
            // Farm actions read the worker's current grade on the next pass.
            // Only collection and ranch duty have persistent production clocks.
            if (worker.pet.work_status === 6) ranchChanged = true
            if (worker.pet.work_status === 1 || worker.pet.work_status === 2) collectionChanged = true
        }
        if (ranchChanged) retimeRanches(tables, state, first)
        if (collectionChanged) retimeCollections(tables, state, first)
        if (restock) afterRestock?.(first)
    }
    if (stoppedAt === undefined) settleTo(now)
    const activeWorkers = laborWorkers(tables, state)
    // A table or roster migration can invalidate duty without advancing
    // either revision. Reconcile stale clocks before they can bill a rehire.
    if (
        laborIds.length !== activeWorkers.size ||
        laborIds.some((id) => activeWorkers.get(id)?.key !== next.labor[id].key)
    )
        delete next.source
    for (const [guid, worker] of activeWorkers) {
        const record = next.labor[guid]
        if (record?.key !== worker.key) continue
        chargeLabor(state, record, worker, Math.max(record.from, stoppedAt ?? now))
        // settleCollections has already closed the achievement interval at
        // the exact fill time. A later withdrawal starts a new interval.
        if (worker.until !== null) {
            finishLaborDish(tables, state, record, guid)
            delete record.emptySince
        }
    }
    // Final billing may replace a profile but never changes its assignment,
    // work rate or storage cutoff. Reuse the assignment scan for projection.
    const current = actorReader(petView(state))
    for (const [guid, worker] of activeWorkers) worker.pet = current(guid)
    const petChanged = satietySignature(state, laborIds, current) !== before
    if (petChanged) state.petRevision = (state.petRevision ?? 0) + 1
    const displayChanged = publish(tables, state, next, now, policy, clientDriven, activeWorkers)
    return {
        changed: true,
        displayChanged,
        plantedTrees: actions > 0 && readDraftField(state.home, 'treePlantProgress')?.revision !== treeRevision,
        homeChanged: (state.homeRevision ?? 0) !== homeRevision,
        petChanged,
    }
}
// The client shows the pre-harvest model only for state 3 (HomeBuildCropData
// .GetObjId), so the moment a watered crop finishes growing must be published.
// Keyed by the growth start, a new crop on the same field starts over.
function growingUntil(crop) {
    if (crop?.state !== 2 || !crop.seed_id || !(crop.pre_cost_time > 0)) return null
    return crop.state_finish_time
}
function advanceCropStages(state, next, now, earlier) {
    const grown = {}
    let changed = false
    for (const build of state.home.builds) {
        const at = growingUntil(build.crop_info)
        if (at === null) continue
        if (at > now) {
            earlier(at)
            continue
        }
        grown[build.guid] = build.crop_info.state_start_time
        if (next.grown?.[build.guid] !== grown[build.guid]) changed = true
    }
    next.grown = grown
    if (changed) state.homeRevision = (state.homeRevision ?? 0) + 1
}
export function cropStagePresentation(tables, state, build) {
    const crop = build.crop_info
    if (!crop?.seed_id) return build
    // RefreshNxNFieldView hides a planted cell whose main GUID differs.
    // A single field is its own root on 6102, including on tree updates.
    const single =
        !crop.main_build_guid &&
        !crop.follower_build_guids?.length &&
        tables.find('home_seeds', crop.seed_id)?.homeItemSize === '2|2'
    const grown =
        crop.state === 2 &&
        state.home.automation?.grown?.[build.guid] === crop.state_start_time &&
        crop.state_start_time !== undefined
    if (!single && !grown) return build
    const view = { ...crop }
    if (single) {
        view.main_build_guid = build.guid
        view.follower_build_guids = []
    }
    if (grown) {
        view.state = 3
        view.state_start_time = crop.state_finish_time
        view.state_finish_time = crop.state_finish_time + crop.pre_cost_time
    }
    return { ...build, crop_info: view }
}
// LOCAL: advance the wire timestamp once, even after many offline periods.
// Billing may settle fractional seconds of a period or be capped by farm catch-up.
function advanceDisplayClock(record, worker, earlier) {
    const end = Math.min(record.from, worker.until ?? record.from)
    const paused = record.paused || worker.pet.work_pause || worker.until !== null
    const start = record.displayAt
    if (!Number.isSafeInteger(start) || start <= 0 || start > end || (record.displayStopped && !paused))
        record.displayAt = end
    else if (!record.displayStopped) record.displayAt = end - ((end - start) % worker.period)
    if (paused) record.displayStopped = true
    else {
        delete record.displayStopped
        earlier(record.displayAt + worker.period)
    }
    return record.displayAt !== start
}
function publish(tables, state, next, now, policy, clientDriven, workers = laborWorkers(tables, state)) {
    let displayChanged = false
    let at = null
    const earlier = (value) => {
        if (value !== null && value !== undefined) at = at === null ? value : Math.min(at, value)
    }
    if (clientDriven && !next.farm.behind) {
        next.farm.driven = true
        next.farm.from = Math.max(next.farm.from, now)
    }
    advanceCropStages(state, next, now, earlier)
    for (const [guid, worker] of workers) {
        const record = next.labor[guid]
        if (record?.key !== worker.key) continue
        earlier(laborEvent(tables, state, record, worker, next.refillAt, true))
        if (policy.satiety.displayClock && worker.continuesEmpty && advanceDisplayClock(record, worker, earlier))
            displayChanged = true
    }
    if (!clientDriven) {
        earlier(state.home.perennialWaterSchedule?.next_at || null)
        earlier(state.home.dnaTreeSchedule?.next_at || null)
    }
    if (next.farm.behind) at = now + 1
    else if (!clientDriven && (next.farmAt !== undefined || farmHasWorkers(tables, state))) {
        // Actions keep their exact times, but a player who is out adventuring
        // does not need a full home update for every single field.
        const farmAt = next.farmAt === undefined ? nextFarmAction(tables, state, next.farm, next.treeFrom) : next.farmAt
        if (farmAt !== null) earlier(Math.max(farmAt, now + policy.farm.settleSeconds))
    }
    delete next.farmAt
    next.nextAt = at === null ? null : Math.max(now + 1, at)
    const { free } = state.home.automation ?? {}
    state.home.automation = { ...next, free: free ?? next.free }
    return displayChanged
}

// Called after a handler: follows new dispatches, feeds stopped pets when food
// was added, and staffs empty stations from the hub.
export function reconcileHomeAutomation(
    tables,
    state,
    now,
    policy,
    { clientDriven = false, stationEdit = false, meals } = {},
) {
    if (!policy || !readDraftField(state.home, 'builds')) return false
    const homeRevision = state.homeRevision ?? 0,
        petRevision = state.petRevision ?? 0,
        source = `${homeRevision}:${petRevision}:${clientDriven}`
    const saved = readDraftField(state.home, 'automation')
    if (
        saved?.version &&
        saved.source === source &&
        saved.emptyMode === policy.satiety.empty &&
        saved.refillAt === policy.satiety.refillAt
    )
        return false
    // A full station stops scheduling satiety changes. A claim or capacity
    // upgrade can resume it hours later without an intervening labor tick.
    const blocked = Object.values(readDraftField(state.home, 'collectionProduction') ?? {})
        .filter((job) => job.blocked && job.pet !== '0')
        .map((job) => job.pet)
    const stationed = reconcileFreeStations(tables, state, now, policy)
    // A precise dispatch can leave the free roster unchanged. Its collection
    // job must already exist when laborWorkers checks the two-way binding.
    if (stationEdit || stationed || blocked.length) retimeCollections(tables, state, now)
    const next = ledger(state, now),
        workers = laborWorkers(tables, state)
    next.emptyMode = policy.satiety.empty
    // Settle the preceding interval under the saved rule before adopting a
    // different threshold. Never charge historical meals on a policy change.
    next.refillAt = policy.satiety.refillAt
    const refillAt = homeConstant(tables, next.refillAt)
    let petChanged = false
    for (const [guid, record] of Object.entries(next.labor)) {
        if (workers.get(guid)?.key === record.key) continue
        // Left this job. Time already worked was charged by the settlement
        // that ran before the handler, up to the last due event.
        if (record.paused) {
            resumeLabor(state, record, guid)
            petChanged = true
        }
        if (finishLaborDish(tables, state, record, guid)) petChanged = true
        delete next.labor[guid]
    }
    for (const [guid, worker] of workers) {
        const record = (next.labor[guid] ??= { key: worker.key, from: now, paused: false })
        if (worker.until !== null) {
            if (finishLaborDish(tables, state, record, guid)) petChanged = true
            continue
        }
        if (blocked.includes(guid)) {
            record.from = now
            delete record.emptySince
        }
        if (record.paused || record.emptySince || worker.pet.satiety_val <= refillAt) {
            if (record.paused) record.from = now
            if (
                settleLaborHunger(
                    tables,
                    state,
                    record,
                    worker,
                    next.emptyMode,
                    now,
                    next.refillAt,
                    meals,
                    meals ? policy.satiety.onlineDishSeconds : 0,
                )
            )
                petChanged = true
        }
    }
    if (petChanged) {
        state.petRevision = (state.petRevision ?? 0) + 1
        retimeRanches(tables, state, now)
        retimeCollections(tables, state, now)
    }
    if (clientDriven) next.farm.driven = true
    else if (next.farm.driven && !next.farm.behind) next.farm = { from: now, next: {} }
    publish(tables, state, next, now, policy, clientDriven)
    state.home.automation.source = `${state.homeRevision ?? 0}:${state.petRevision ?? 0}:${clientDriven}`
    return stationed || petChanged || (state.homeRevision ?? 0) !== homeRevision
}
export const homeClientDriven = (tables, state, session) => !!session?.entered && inHome(tables, state)
