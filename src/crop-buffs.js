import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { findFarmWork } from './farm-work-context.js'
import { homeBuffRate, homeBuffValues, hasHomeTalentBuff, homeConstant, laborEfficiency } from './home-buffs.js'
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'

// Use the same indexed active-level and condition evaluation as the other
// home bonuses. The second 1049 slot is an item count, not a percentage.
function values(tables, state, crop, id, pet) {
    const tuples = homeBuffValues(tables, state, id, { 1021: crop.cropType }, pet)
    if (!tuples.length) return [0, 0]
    const config = tables.find('home_buff', id)
    ensure(config, 'Missing crop buff configuration', ErrorCode.GameConfig)
    ensure(config.type === 2 && config.algorithmType === 3, 'Unsupported crop buff algorithm', ErrorCode.FunctionClosed)
    let rate = 0,
        count = 0
    for (const pair of tuples) {
        ensure(
            pair.length === (id === 1049 ? 2 : 1) && pair.every((n) => Number.isSafeInteger(n) && n >= 0),
            'Invalid crop buff parameters',
            ErrorCode.GameConfig,
        )
        rate += pair[0]
        count += pair[1] ?? 0
    }
    return [rate, count]
}
function workerRate(tables, state, build, crop, id, slot) {
    if (!hasHomeTalentBuff(tables, id)) return 0
    const worker = findFarmWork(tables, state, build, slot)
    return worker ? values(tables, state, crop, id, worker.pet)[0] : 0
}
export function cropGrowthReduction(tables, state, crop) {
    return values(tables, state, crop, 1048)[0]
}
export function cropYield(tables, state, crop) {
    const [extraChance, extraCount] = values(tables, state, crop, 1049)
    return { extraChance, extraCount }
}
export function cropBuffs(tables, state, build, crop) {
    return {
        growthReduction: cropGrowthReduction(tables, state, crop),
        ...cropYield(tables, state, crop),
        goldenChance: workerRate(tables, state, build, crop, 1041, 'harvest_pet'),
    }
}
// 1013 belongs to the pet that sowed the field and is fixed at sowing. 1023 and
// the watering ability belong to the pet that watered it. All of them shorten
// the same growth time, which the client adds up before applying (ADD buffs).
export function sowingGrowthReduction(tables, state, pet) {
    return pet ? homeBuffRate(tables, state, 1013, {}, pet) : 0
}
export function workerGrowthReduction(tables, state, build, sown = Number(state.home?.cropSowers?.[build?.guid] ?? 0)) {
    const guid = String(build?.crop_info?.water_pet ?? '0')
    if (guid === '0') return sown
    const pet = findActor(petView(state) ?? [], guid)
    if (!pet) return sown
    return (
        sown +
        homeBuffRate(tables, state, 1023, {}, pet) +
        laborEfficiency(
            tables,
            pet,
            homeConstant(tables, 'HOME_PET_AUTOWATER__LABORTYPE'),
            'WaterTimeReduct',
            'HOME_LABOR_WATERING__DECREASE',
        )
    )
}
// Chance, in basis points, that a sowing pet does not use up the seed.
export function seedSavingChance(tables, pet) {
    return laborEfficiency(
        tables,
        pet,
        homeConstant(tables, 'HOME_PET_AUTOSOW_LABORTYPE'),
        'SeedRecycle',
        'HOME_LABOR_PLANT_DECREASE',
    )
}
// Added chance, in basis points, that a harvesting pet also brings back a seed.
export function seedHarvestChance(tables, pet) {
    return laborEfficiency(
        tables,
        pet,
        homeConstant(tables, 'HOME_PET_AUTOHARVEST__LABORTYPE'),
        'SeedHarvest',
        'HOME_LABOR_HARVEST_DECREASE',
    )
}
export function waterUpgradeChance(tables, state, build, crop) {
    return workerRate(tables, state, build, crop, 1040, 'water_pet')
}
