import { configuredLaborGrade } from './pet-labor.js'
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { laborTimeReduction, homeConstant } from './home-buffs.js'
import { currentHomeTalentRows } from './home-production-clock.js'
import { canAssistProduction } from './home-station-fit.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogs = new WeakMap()
const f32 = Math.fround
const list = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
function catalog(tables) {
    if (!catalogs.has(tables))
        catalogs.set(tables, {
            technology: tables
                .get('home_technology')
                .filter((row) => list(row.buffId).some((id) => id === 4001 || id === 4002)),
        })
    return catalogs.get(tables)
}
function value(tables, rows, id, element) {
    const config = tables.find('home_buff', id)
    ensure(config && [1, 2].includes(config.type), 'Missing hatch time buff configuration', ErrorCode.GameConfig)
    // Current 4001 and 4002 both use ADD (3). Do not guess a future merge rule.
    ensure(config.algorithmType === 3, 'Hatch time buff merge requires support', ErrorCode.FunctionClosed)
    let result = 0
    for (const row of rows) {
        const ids = list(row.buffId)
        if (!ids.includes(id)) continue
        const conditions = String(row.buffCondition ?? '')
            .split('|')
            .filter(Boolean)
            .map((term) => term.split('#').map(Number))
        ensure(
            conditions.every((term) => term.length === 2 && term.every(Number.isSafeInteger)),
            'Invalid hatch buff condition',
            ErrorCode.GameConfig,
        )
        const matches = ([key, wanted]) => key === 2023 && wanted === element
        if (!(row.buffConditionLogic === 2 ? conditions.some(matches) : conditions.every(matches))) continue
        const params = String(row.buffParams ?? '').split('|')
        for (let i = 0; i < ids.length; i++)
            if (ids[i] === id) {
                const raw = Number(params[i])
                ensure(Number.isFinite(raw) && raw >= 0, 'Invalid hatch time buff value', ErrorCode.GameConfig)
                result = f32(result + (config.type === 2 ? f32(f32(raw) / 10000) : f32(raw)))
            }
    }
    return result
}
// PetStore.GetEggIncubationTime0601c5da calls GetQualityTimeReduct
// with buildType12 for its production/worker quote; the old Lua moved to IL.
// The similarly named GetPetEggHatchTimeReduct is NOT this consumer's helper.
export function hatchSeconds(tables, state, build, eggConfig, fatigue) {
    ensure(
        eggConfig && Number.isSafeInteger(eggConfig.eggTime) && eggConfig.eggTime > 0,
        'Invalid incubation duration',
        ErrorCode.GameConfig,
    )
    const station = tables.find('home_building_production', build.build_id)
    ensure(station, 'Missing hatch station configuration', ErrorCode.BuildProductConfNotFound)
    const data = catalog(tables),
        guid = String(build.station_pet_guid ?? '0')
    const assigned = guid === '0' ? undefined : findActor(petView(state) ?? [], guid)
    ensure(guid === '0' || assigned, 'Hatch worker is not owned', ErrorCode.PetNotExist)
    ensure(
        !assigned || assigned.work_build === build.guid,
        'Hatch worker does not belong to this station',
        ErrorCode.PetNotMatchBuild,
    )
    const worker = canAssistProduction(tables, station, assigned) ? assigned : undefined
    const rows = worker?.talent_id === undefined ? [] : currentHomeTalentRows(tables, worker)
    for (const row of data.technology)
        if (state.home?.technology?.levels?.[row.type]?.level === row.level) rows.push(row)
    const base = f32(eggConfig.eggTime)
    const fixed = value(tables, rows, 4001, eggConfig.element)
    let reduction = value(tables, rows, 4002, eggConfig.element)
    if (worker) {
        const types = list(station.laborType)
        const labor = worker.labor_infos
            ?.filter((r) => types.includes(r?.labor_id) && configuredLaborGrade(tables, r.labor_grade))
            .at(-1)
        ensure(labor, 'Pet lacks required hatch ability', ErrorCode.PetLaborNotMatch)
        const efficiency = tables.find('home_labor_efficiency', labor.labor_grade)
        ensure(
            efficiency && Number.isFinite(efficiency.EggTimeReduct),
            'Missing hatch labor grade',
            ErrorCode.GameConfig,
        )
        const tired = fatigue ?? worker.satiety_val < homeConstant(tables, 'PET_HOME_TIRED_SATIETY')
        const laborReduction = laborTimeReduction(
            base,
            efficiency.EggTimeReduct,
            tired ? homeConstant(tables, 'HOME_LABOR_EGG_DECREASE') : undefined,
        )
        reduction = f32(reduction + laborReduction)
    }
    const minimum = homeConstant(tables, 'HOME_HATCH_BOTTOM_TIME')
    ensure(Number.isSafeInteger(minimum) && minimum > 0, 'Invalid minimum hatch duration', ErrorCode.GameConfig)
    const seconds = Math.max(minimum, Math.floor(f32(f32(base * f32(1 - reduction)) - fixed)))
    ensure(Number.isSafeInteger(seconds) && seconds > 0, 'Invalid effective incubation duration', ErrorCode.GameConfig)
    return seconds
}
