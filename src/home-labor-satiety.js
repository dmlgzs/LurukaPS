import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeBuffRate, homeConstant } from './home-buffs.js'
import { farmWorkSlots, matchesFarmWorker } from './farm-work-context.js'
import { collectionStation } from './home-collection.js'
import { collectionWorkerGrade } from './home-station-fit.js'
import { matchesRanchHarvester } from './ranch.js'
import { editPet, petView, petByGuid } from './roster-draft.js'
import { actorReader } from './roster-index.js'
import { currentPetSatietyBalance, debitMountPetSatiety, creditMountPetSatiety } from './production-work.js'
import { applyProductionFeeding, planFullMeal } from './production-work-food.js'
import { TaskGraphs } from './tasks.js'
import { recordTimedFoodTargets } from './task-work-food-witness.js'
import { startTimedEmptyWork, stopHomeEmptyWork } from './home-empty-work-progress.js'
import {
    workFraction as F,
    workSub as sub,
    workMul as mul,
    workDiv as div,
    workCompare as cmp,
    workFloor as floor,
    workCeil as ceil,
    workNumber as number,
} from './production-work-fractions.js'

// Timed satiety for farm, collection and ranch-harvest pets. Crafting pets pay
// per crafted unit in production-work.js and are not touched here.
// home_labor_capacity.satietyScore is "seconds|points": the client's
// HomeStoreModule_Satiety.CalculateSatietyTimeStamp ends work at
// start + seconds / points * satiety.
const rates = new WeakMap()
function rate(tables, capacity) {
    let map = rates.get(tables)
    if (!map) {
        map = new Map()
        for (const row of tables.get('home_labor_capacity')) {
            const [seconds, points] = String(row.satietyScore ?? '')
                .split('|')
                .map(Number)
            if (seconds > 0 && points > 0) map.set(row.laborCapacityId, { seconds, perSecond: F(points, seconds) })
        }
        rates.set(tables, map)
    }
    return map.get(capacity) ?? null
}
// When a full warehouse stopped a collection clock, work ended at that moment.
function blockedAt(job) {
    const clock = job.clocks.find((row) => row.remaining > 0) ?? job.clocks[0]
    return clock ? Math.floor(clock.next - (clock.remaining ?? 0) * clock.seconds) : null
}
export function laborWorkers(tables, state) {
    const home = state.home,
        assigned = actorReader(petView(state)),
        result = new Map()
    const offer = (pet, build, context, until = null) => {
        const capacity = rate(tables, pet.capacity_id)
        if (!capacity) return
        const saving = Math.min(10000, homeBuffRate(tables, state, 5001, context, pet))
        result.set(pet.guid, {
            pet,
            until,
            continuesEmpty: context[2033] === 16 || context[2033] === 24,
            key: `${pet.work_status}:${build}:${pet.capacity_id}`,
            period: capacity.seconds,
            rate: mul(capacity.perSecond, F(Math.max(0, Math.floor(10000 - saving)), 10000)),
        })
    }
    for (const build of home.builds) {
        if (!build.locate) continue
        if (build.auto_info && build.status === 1)
            for (const [capacity, slot] of farmWorkSlots) {
                const pet = assigned(build.auto_info[slot])
                if (matchesFarmWorker(tables, build, capacity, pet)) offer(pet, build.guid, { 2033: 16 })
            }
        if (build.build_type === 24) {
            const pet = assigned(String(build.station_pet_guid ?? '0')),
                job = home.collectionProduction?.[build.guid]
            if (!pet || (!pet.work_pause && job?.pet !== pet.guid)) continue
            const station = collectionStation(tables, build)
            if (!collectionWorkerGrade(tables, station, build, pet)) continue
            offer(
                pet,
                build.guid,
                { 2033: 24, 2034: station.groupId },
                !pet.work_pause && job.blocked ? blockedAt(job) : null,
            )
        }
    }
    for (const ranch of Object.values(home.ranches ?? {})) {
        const pet = assigned(String(ranch.harvest_pet ?? '0'))
        if (matchesRanchHarvester(tables, ranch, pet)) offer(pet, `r${ranch.block_id}`, { 2033: 53 })
    }
    return result
}
function capacityOf(tables, pet) {
    const cap = tables.find('pet_home_talent', pet.config_id)?.satietyScore
    ensure(Number.isSafeInteger(cap) && cap > 0, 'Pet satiety capacity is missing', ErrorCode.PetHomeConfNotExist)
    return cap
}
// A timed worker reserves just its next dish. The reservation and stock
// change commit together so another worker cannot spend the same item.
function feed(tables, state, record, pet, balance, meals, at, duration) {
    const cap = capacityOf(tables, pet)
    const room = cap - number(F(ceil(balance)))
    const plan = planFullMeal(tables, state, room, cmp(balance, 0) === 0, !!duration)
    if (!plan?.satisfied) return false
    const previousHome = state.home
    applyProductionFeeding(state, plan, duration ? undefined : meals, pet.guid, at)
    const gain = number(F(plan.recovery))
    let credited
    if (duration) {
        const { buildGuid, itemId } = plan.transfers[0]
        record.meal = { buildGuid, foodId: itemId, start: at, finish: at + duration, gain }
        editPet(state, pet.guid).canteen_id = buildGuid
        // The stock target is observed at deduction, not at the next tick.
        credited = plan
    } else credited = creditMountPetSatiety(state, pet.guid, gain, cap)
    recordTimedFoodTargets(state, previousHome, at, () => new TaskGraphs(tables), pet.guid, plan, credited)
    state.homeRevision = (state.homeRevision ?? 0) + 1
    return true
}

// If duty ends mid-bite, finish the already consumed serving without
// starting another one. A reconnect uses this same persisted deadline.
export function finishLaborDish(tables, state, record, guid) {
    const meal = record.meal
    if (!meal) return false
    delete record.meal
    const pet = petByGuid(state, guid)
    if (pet) {
        const cap = capacityOf(tables, pet)
        if (cmp(currentPetSatietyBalance(state, pet), cap) < 0) creditMountPetSatiety(state, guid, meal.gain, cap)
        if (pet.canteen_id === meal.buildGuid) editPet(state, guid).canteen_id = 0
    }
    state.homeRevision = (state.homeRevision ?? 0) + 1
    return true
}
const seconds = (value, perSecond) => (cmp(perSecond, 0) === 0 ? null : div(value, perSecond))
function empty(record, worker, balance) {
    const left = seconds(balance, worker.rate)
    return left === null ? null : record.from + number(F(ceil(left)))
}
// First whole second at which the wire value drops below `limit`.
function below(record, worker, balance, limit) {
    if (cmp(balance, limit) < 0) return null
    const left = seconds(sub(balance, limit), worker.rate)
    return left === null ? null : record.from + number(F(floor(left))) + 1
}
export function chargeLabor(state, record, worker, to) {
    const end = worker.until === null ? to : Math.min(to, Math.max(record.from, worker.until))
    if (!record.meal && !record.emptySince && !worker.pet.work_pause && end > record.from && cmp(worker.rate, 0) > 0)
        debitMountPetSatiety(state, worker.pet.guid, mul(worker.rate, end - record.from))
    record.from = to
}
// Next moment at which this worker's own condition changes: it runs empty, or
// it becomes tired and slower.
export function laborEvent(tables, state, record, worker, refillAt, includeWire = false) {
    if (record.meal) return record.meal.finish
    if (record.paused || worker.pet.work_pause || record.emptySince || worker.until !== null) return null
    const balance = currentPetSatietyBalance(state, worker.pet),
        limit = homeConstant(tables, 'PET_HOME_TIRED_SATIETY')
    // Trigger only on a downward crossing. If food is absent at the boundary,
    // the next event is fatigue, depletion or an explicit restock.
    const early = refillAt === 'PET_HOME_TIRED_SATIETY' && cmp(balance, limit) > 0
    let at = empty(record, worker, early ? sub(balance, limit) : balance)
    if (!early) {
        const fatigue = below(record, worker, balance, limit)
        if (fatigue !== null && (at === null || fatigue < at)) at = fatigue
    }
    // Only the online wake-up needs the next integer change. Reuse the
    // same validated balance; offline catch-up still jumps between meals.
    if (!includeWire) return at
    const wire = cmp(balance, 0) <= 0 ? record.from : below(record, worker, balance, F(floor(balance)))
    return wire !== null && (at === null || wire < at) ? wire : at
}
// Empty workers must wait for a food or job change, never another zero-time
// depletion event. Their crop and gathering clocks still run independently.
export function settleLaborHunger(
    tables,
    state,
    record,
    worker,
    mode,
    at,
    refillAt = 'HOME_PET_SATIETY_RESTORE_BOUNDARY',
    meals,
    dishSeconds = 0,
) {
    if (record.meal?.finish > at) return false
    const lastDish = record.meal
    const continuing = finishLaborDish(tables, state, record, worker.pet.guid)
    const pet = petByGuid(state, worker.pet.guid),
        boundary = homeConstant(tables, 'HOME_PET_SATIETY_RESTORE_BOUNDARY')
    const balance = currentPetSatietyBalance(state, pet)
    const empty = cmp(balance, boundary) <= 0
    const continued = worker.continuesEmpty && mode === 'tired-farm-and-collection'
    const fed =
        (continuing || empty || cmp(balance, homeConstant(tables, refillAt)) <= 0) &&
        feed(tables, state, record, pet, balance, meals, at, continued ? dishSeconds : 0)
    if (continuing && !fed && meals)
        meals.set(pet.guid + ':' + lastDish.foodId, { pet_guid: pet.guid, food_id: lastDish.foodId, at })
    if (record.emptySince && (!continued || !empty || fed || worker.until !== null || pet.work_pause)) {
        stopHomeEmptyWork(tables, state, pet.guid, worker.until ?? at)
        delete record.emptySince
        record.from = at
        state.homeRevision = (state.homeRevision ?? 0) + 1
    }
    if (!empty || fed || continued) {
        const resumed = record.paused
        if (record.paused) resumeLabor(state, record, pet.guid)
        if (
            continued &&
            !fed &&
            cmp(balance, 0) === 0 &&
            !record.emptySince &&
            worker.until === null &&
            (!pet.work_pause || resumed)
        ) {
            record.emptySince = at
            record.from = at
            startTimedEmptyWork(tables, state, pet, record.key, at)
            state.homeRevision = (state.homeRevision ?? 0) + 1
        }
        return fed || resumed || continuing
    }
    if (record.paused) return false
    record.paused = true
    editPet(state, pet.guid).work_pause = true
    return true
}
export function resumeLabor(state, record, guid) {
    record.paused = false
    const pet = editPet(state, guid)
    if (pet) pet.work_pause = false
}
