import { configuredLaborGrade } from './pet-labor.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { productionTables } from './production-tables.js'
import { ensure } from './handlers/common.js'
import { hatchSeconds } from './hatching-time.js'
import { canAssistProduction } from './home-station-fit.js'
import { homeBuffValues, homeConstant, laborTimeReduction } from './home-buffs.js'
const f32 = Math.fround
const list = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
function buffValue(tables, state, id, context, pet) {
    const config = tables.find('home_buff', id)
    ensure(config, 'Missing production buff configuration', ErrorCode.GameConfig)
    let value = 0
    for (const [raw] of homeBuffValues(tables, state, id, context, pet)) {
        const v = config.type === 2 ? f32(raw / 10000) : raw
        switch (config.algorithmType) {
            case 1:
            case 3:
            case 4:
                value = f32(value + v)
                break
            case 5:
                value = (1 + value) * (1 + v) - 1
                break
            case 6:
                value = 1 - (1 - value) * (1 - v)
                break
            case 7:
                value = value === 0 ? v : Math.min(value, v)
                break
            default:
                ensure(false, 'Unsupported production buff algorithm', ErrorCode.FunctionClosed)
        }
    }
    return value
}

export function productionWorker(tables, state, build) {
    const guid = String(build.station_pet_guid ?? '0')
    if (guid === '0') return
    const pet = findActor(petView(state) ?? [], guid)
    if (
        pet?.work_build === build.guid &&
        [1, 2].includes(pet.work_status) &&
        canAssistProduction(tables, tables.find('home_building_production', build.build_id), pet)
    )
        return pet
}
// ResolveMatchedLaborGrade takes the last compatible entry in wire order.
export function productionLabor(tables, station, pet) {
    if (!pet) return
    const types = list(station.laborType)
    return pet.labor_infos?.findLast(
        (entry) => types.includes(entry?.labor_id) && configuredLaborGrade(tables, entry.labor_grade),
    )
}

export function productionSeconds(tables, state, build, recipe, worker, tired) {
    ensure(Number.isInteger(recipe.time) && recipe.time > 0, 'Invalid production duration', ErrorCode.HomeNoProductConf)
    const station = tables.find('home_building_production', build.build_id)
    ensure(station, 'Missing production station configuration', ErrorCode.BuildProductConfNotFound)
    const pet = worker === undefined ? productionWorker(tables, state, build) : worker
    const context = { 2021: station.type }
    const fixed = buffValue(tables, state, 5007, context, pet)
    if (fixed !== 0) {
        ensure(Number.isInteger(fixed) && fixed > 0, 'Invalid fixed production duration', ErrorCode.HomeNoProductConf)
        return fixed
    }
    const reduction = buffValue(tables, state, 2011, context, pet)
    const base = f32(recipe.time)
    let laborReduction = 0
    if (pet && [2, 8, 10].includes(build.build_type)) {
        const labor = productionLabor(tables, station, pet)
        if (labor) {
            const efficiency = tables.find('home_labor_efficiency', labor.labor_grade)
            ensure(efficiency, 'Missing labor efficiency grade', ErrorCode.GameConfig)
            const fatigued = tired ?? pet.satiety_val < homeConstant(tables, 'PET_HOME_TIRED_SATIETY')
            laborReduction = laborTimeReduction(
                base,
                build.build_type === 8 ? efficiency.AccessoryTimeReduct : efficiency.TimeReduct,
                fatigued ? homeConstant(tables, 'HOME_LABOR_PROCESS_DECREASE') : undefined,
            )
        }
    }
    const minimum = homeConstant(tables, 'HOME_PROCESS_PRODUCT_TIME')
    ensure(Number.isInteger(minimum) && minimum > 0, 'Invalid minimum production duration', ErrorCode.HomeNoProductConf)
    const buffed = f32(base * f32(1 - reduction))
    const seconds = Math.floor(Math.max(minimum, f32(buffed * f32(1 - laborReduction))))
    ensure(
        Number.isSafeInteger(seconds) && seconds > 0,
        'Invalid effective production duration',
        ErrorCode.HomeNoProductConf,
    )
    return seconds
}

// Existing work epochs stay managed even if a later policy narrows its scope.
// Previously queued eggs have no hatchConfigId and retain their original clock.
export function usesWorkLedger(job, policy) {
    if (job.workEpoch !== undefined) return true
    if (!policy) return false
    if (job.kind === 'hatch') return job.hatchConfigId !== undefined && policy.hatch?.cost === 'pet_egg.satietyScore'
    return policy.scope.includes(job.kind ?? 'ordinary')
}

export function retimeProduction(tables, state, now, policy) {
    tables = productionTables(tables)
    let changed = false
    for (const build of state.home?.builds ?? []) {
        let jobs = readDraftField(state.home, 'productionJobs')?.[build.guid]
        if (!jobs?.length || jobs.every((job) => usesWorkLedger(job, policy))) continue
        const updates = jobs.map((job) => {
            if (usesWorkLedger(job, policy)) return job.seconds
            if (now >= job.start + job.count * job.seconds) return job.seconds
            if (job.kind === 'hatch') {
                const egg = readDraftField(state, 'petEggs')?.find((e) => e.guid === job.eggGuid)
                ensure(egg, 'Hatch egg missing', ErrorCode.EggNotExist)
                return hatchSeconds(tables, state, build, tables.find('pet_egg', egg.configid))
            }
            const recipe = tables.find(job.kind === 'accessory' ? 'accessory_product' : 'products', job.productId)
            return recipe
                ? productionSeconds(
                      tables,
                      state,
                      build,
                      job.kind === 'accessory' ? { ...recipe, time: recipe.time * 60 } : recipe,
                  )
                : job.seconds
        })
        if (!jobs.some((job, i) => job.seconds !== updates[i])) continue
        jobs = state.home.productionJobs[build.guid]
        let end = now
        for (let i = 0; i < jobs.length; i++) {
            const job = jobs[i],
                seconds = updates[i]
            if (usesWorkLedger(job, policy)) {
                end = Math.max(end, job.workProjection?.total_finish_time ?? now)
                continue
            }
            if (now >= job.start + job.count * job.seconds) continue
            if (job.start <= now) {
                const progress = (now - job.start) / job.seconds
                // Keep completed units and the current unit's proportional work.
                // Ceil keeps integer wire timestamps without awarding work early.
                job.start = Math.ceil(now - progress * seconds)
            } else job.start = end
            job.seconds = seconds
            end = job.start + job.count * seconds
        }
        changed = true
    }
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
