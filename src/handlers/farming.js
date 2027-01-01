import { recordSuccessfulTreePlantings } from '../tree-plant-progress.js'
import { clearFruitTreeStars } from '../fruit-tree-stars.js'
import { settleTreeSurprise } from '../fruit-tree-surprise.js'
import {
    dnaTreeDefinition,
    initializeDnaTree,
    waterDnaTree,
    dnaTreeReady,
    dnaTreeHarvestPlan,
    advanceDnaTree,
    clearDnaTree,
} from '../dna-fruit-trees.js'
import {
    perennialDefinition,
    initializePerennialPlant,
    waterPerennialCrop,
    perennialReady,
    perennialHarvestPlan,
    advancePerennialHarvest,
    clearPerennialRoot,
} from '../perennial-crops.js'
import { ErrorCode } from '../error-codes.js'
import { ensureHome } from '../home.js'
import { homeConstant } from '../home-buffs.js'
import { validatePlacement, homeCondition } from '../home-grid.js'
import { preparedSystemAccess } from '../system-access.js'
import { spend } from '../inventory.js'
import { grantRewards } from '../rewards.js'
import { ensure } from './common.js'
import { cropGrowth, ensureCropOutcome, applyWateringUpgrade, planExtraSeed } from '../crop-rewards.js'
import { seedHarvestChance, seedSavingChance, sowingGrowthReduction } from '../crop-buffs.js'
import {
    farmWorker,
    chooseFarmSeed,
    consumeFarmSeed,
    storeFarmHarvest,
    requireHomeManagement,
} from '../farm-storage.js'

import { cropFootprint, linkedCropFields } from '../crop-footprint.js'
import { transplantCrop } from '../crop-transplant.js'
import { recordManualFarmHarvest } from '../farm-harvest-progress.js'
import { recordFieldReclamation } from '../field-reclamation-progress.js'
import { TaskGraphs } from '../tasks.js'
import { recordTaskCultivation } from '../task-cultivated-land.js'
import { refundAcquisitionContext } from '../home-currency-acquisition.js'

function homeInScene(tables, state) {
    const mapId = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
    ensure(state.world.map_id === mapId, 'Field work requires the home scene', ErrorCode.PlayerNotInHome)
    return ensureHome(tables, state)
}

function requireFieldAccess(tables, state, system) {
    const open =
        preparedSystemAccess(tables, state, system) ??
        homeCondition(tables.find('system_unlock', system).unlockCondi, state)
    ensure(open, 'Field operation is locked', ErrorCode.HomeFieldSysLock)
}

function field(tables, home, guid, allowMissing = false) {
    const build = home.builds.find((item) => item.guid === guid)
    if (allowMissing && !build && guid > 0) return
    return requireField(tables, build)
}

function requireField(tables, build) {
    ensure(
        build && tables.get('home_fieldtype').some((row) => row.homeBuildingId === build.build_id),
        'Farmland is not owned',
        ErrorCode.HomeFieldNotOpen,
    )
    return build
}

// Requests keep their own order. Only retain the requested rows, and never
// cache mutable building references across home transactions.
function batchFields(tables, home, guids) {
    if (guids.length === 1) return [field(tables, home, guids[0])]
    const pending = new Set(guids),
        found = new Map()
    for (const build of home.builds) {
        if (!pending.delete(build.guid)) continue
        found.set(build.guid, build)
        if (!pending.size) break
    }
    return guids.map((guid) => requireField(tables, found.get(guid)))
}

function seed(tables, itemId, fieldType) {
    const item = tables.find('common_item', itemId)
    ensure(item, 'Missing seed item configuration', ErrorCode.HomeSeedIdNotInItemConf)
    ensure(item.type === 310, 'Item is not a seed', ErrorCode.HomeSeedTypeError)
    const config = tables.find('home_seeds', item.subId)
    ensure(config, 'Missing seed configuration', ErrorCode.HomeSeedIdNotInSeedConf)
    ensure(
        config && String(config.fieldType).split('|').map(Number).includes(fieldType),
        'Seed is not compatible with this field',
        ErrorCode.HomeFieldTypeDismatch,
    )
    ensure(
        [1, 2, 3].includes(config.harvestType),
        'Perennial crops require their dedicated planting lifecycle',
        ErrorCode.FunctionClosed,
    )
    if (config.harvestType === 2) perennialDefinition(tables, config)
    if (config.harvestType === 3) dnaTreeDefinition(tables, config)
    return config
}

function growthSeconds(config, tables, state, build) {
    return cropGrowth(config, tables, state, build)
}

// Fixed placement belongs to the field, not to the current crop.
export function clearCrop(home, build) {
    const { field_type, water_max, is_fixed } = build.crop_info
    build.crop_info = { field_type, water_num: water_max, water_max }
    if (is_fixed !== undefined) build.crop_info.is_fixed = is_fixed
    if (home.cropSowers) delete home.cropSowers[build.guid]
}
export function cropRipe(tables, state, build, now) {
    const crop = build.crop_info,
        kind = crop?.seed_id && tables.find('home_seeds', crop.seed_id)?.harvestType
    if (!kind) return false
    if (kind === 3) return dnaTreeReady(state, build, now)
    if (kind === 2) return perennialReady(state, build, now)
    return crop.state === 2 && now >= crop.state_finish_time + crop.pre_cost_time
}

// `worker` names the pet that does the work. Requests resolve it from the
// field; the background farm passes the pet whose turn it is.
export function harvestField(tables, c, home, build, isPet = false, worker = null) {
    const crop = build.crop_info
    ensure(crop?.seed_id, 'Farmland is empty', ErrorCode.HomeFieldNoCrop)
    const config = tables.find('home_seeds', crop.seed_id)
    ensure(config, 'Missing planted crop configuration', ErrorCode.HomeSeedIdNotInSeedConf)
    const perennial = config.harvestType === 2,
        dna = config.harvestType === 3
    ensure(cropRipe(tables, c.state, build, c.now), 'Crop is not ready to harvest', ErrorCode.HomeFieldHarvestTimeLimit)
    const base = dna
        ? dnaTreeHarvestPlan(tables, c.state, build, c.now)
        : perennial
          ? perennialHarvestPlan(tables, c.state, build, c.now)
          : ensureCropOutcome(tables, c.state, build, c.randomInt)
    ensure(base, 'Perennial crops require their dedicated harvest lifecycle', ErrorCode.FunctionClosed)
    const assigned = isPet ? (worker ?? farmWorker(tables, c.state, build, 'harvest_pet')) : null
    const plan = perennial ? settleTreeSurprise(tables, c.state, base) : base
    let granted = []
    if (assigned) {
        const { pet, house } = assigned
        const extra =
            plan.branch === 'normal'
                ? planExtraSeed(tables, crop.seed_id, seedHarvestChance(tables, pet), c.randomInt)
                : []
        storeFarmHarvest(tables, c.state, house, [...plan.rewards, ...extra])
    } else {
        granted = grantRewards(tables, c.state, plan.rewards)
        recordManualFarmHarvest(tables, c.state, build, plan.rewards)
    }
    if (dna) advanceDnaTree(tables, c.state, build, c.now, c.randomInt)
    else if (perennial) advancePerennialHarvest(tables, c.state, build, c.now, c.randomInt)
    else {
        clearCrop(home, build)
        delete home.cropOutcomes[build.guid]
    }
    c.state.homeRevision = (c.state.homeRevision || 0) + 1
    return { build_guid: build.guid, reward: { rewards: granted }, drop_ids: plan.drop_ids }
}

function sow(tables, c, home, { build, fields, config, pet }) {
    Object.assign(build.crop_info, {
        seed_id: config.id,
        state: 1,
        water_num: 0,
        state_start_time: c.now,
        state_finish_time: 0,
        grow_cost_time: 0,
        pre_cost_time: 0,
        is_player_water: false,
    })
    if (fields.length > 1) {
        build.crop_info.main_build_guid = build.guid
        build.crop_info.follower_build_guids = fields.slice(1).map((b) => b.guid)
        for (const follower of fields.slice(1)) follower.crop_info.main_build_guid = build.guid
    }
    if (home.cropOutcomes) delete home.cropOutcomes[build.guid]
    const reduction = sowingGrowthReduction(tables, c.state, pet)
    if (reduction > 0) (home.cropSowers ??= {})[build.guid] = reduction
    else if (home.cropSowers) delete home.cropSowers[build.guid]
    if (config.harvestType === 2) initializePerennialPlant(tables, c.state, build)
    if (config.harvestType === 3) initializeDnaTree(tables, c.state, build, c.randomInt)
}
// A queued worker request can outlive its target. Skip just that field,
// like an idle worker with no seed, before spending anything or rolling.
export function sowFieldByPet(tables, c, home, build, itemId = 0, worker = null) {
    if (c.now < (home.petPlantAfter?.[build.guid] ?? 0)) return false
    const chosen = itemId
        ? { ...(worker ?? farmWorker(tables, c.state, build, 'plant_pet')), itemId }
        : chooseFarmSeed(tables, c.state, build, worker ? [worker] : undefined)
    if (!chosen) return false
    const { pet } = chosen
    const config = seed(tables, chosen.itemId, build.crop_info.field_type),
        fields = cropFootprint(home, build, config, [], new Set())
    ensure(fields.length === 1, 'Large crops cannot be planted by a farm worker', ErrorCode.HomeSeedCanNotPlantByKibo)
    growthSeconds(config)
    const chance = config.harvestType === 1 ? seedSavingChance(tables, pet) : 0,
        saved = chance > 0 && c.randomInt(10000) < chance
    consumeFarmSeed(tables, c.state, chosen.house, chosen.itemId, 1, { saved })
    const planting = { build, fields, config, pet, itemId: chosen.itemId }
    sow(tables, c, home, planting)
    if (home.petPlantAfter) delete home.petPlantAfter[build.guid]
    // Both 6115 and off-scene workers arrive here after a real seed debit.
    if (config.harvestType !== 1) recordSuccessfulTreePlantings(tables, c.state, [planting])
    return true
}
export function waterField(tables, c, home, build, isPet = false, worker = null) {
    const crop = build.crop_info
    ensure(crop?.seed_id, 'Crop does not need watering', ErrorCode.HomeFieldNoCrop)
    const config = tables.find('home_seeds', crop.seed_id)
    ensure(config, 'Missing planted crop configuration', ErrorCode.HomeSeedIdNotInSeedConf)
    const house = isPet ? (worker ?? farmWorker(tables, c.state, build, 'water_pet')).house : null
    if (config.harvestType === 1) ensure(crop.state === 1, 'Crop does not need watering', ErrorCode.HomeFieldWaterFull)
    // The growth calculation reads the watering pet from the crop.
    crop.water_pet = house?.auto_info.water_pet ?? '0'
    if (config.harvestType === 3) waterDnaTree(tables, c.state, build, c.now)
    else if (config.harvestType === 2) waterPerennialCrop(tables, c.state, build, c.now, c.randomInt)
    else {
        ensure(
            config.harvestType === 1,
            'Perennial watering requires its dedicated lifecycle',
            ErrorCode.FunctionClosed,
        )
        if (house) applyWateringUpgrade(tables, c.state, build, c.randomInt)
        const planted = tables.find('home_seeds', crop.seed_id)
        ensure(planted, 'Missing planted crop configuration', ErrorCode.HomeSeedIdNotInSeedConf)
        const { grow, pre } = growthSeconds(planted, tables, c.state, build)
        Object.assign(crop, {
            state: 2,
            state_start_time: c.now,
            state_finish_time: c.now + grow,
            grow_cost_time: grow,
            pre_cost_time: pre,
            water_num: crop.water_max,
        })
        ensureCropOutcome(tables, c.state, build, c.randomInt)
    }
    crop.is_player_water = !isPet
    if (!isPet) home.manualWaterCount = (home.manualWaterCount || 0) + 1
    return house
}

export function registerFarming(on, tables, farmPolicy) {
    let cultivationGraphs
    on('HomeFieldOptionSet', (c, r) => {
        requireHomeManagement(c)
        const home = ensureHome(tables, c.state)
        ensure(
            Number.isInteger(r.option_setting) && r.option_setting >= 0 && r.option_setting <= 0xffffffff,
            'Invalid crop options',
            ErrorCode.InvalidArgument,
        )
        if ((home.cropOptions || 0) !== r.option_setting) {
            home.cropOptions = r.option_setting
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
        }
        return {}
    })
    on('FieldReplant', (c, r) => {
        homeInScene(tables, c.state)
        transplantCrop(tables, c.state, r)
        return {}
    })
    on('FieldOpen', (c, r) => {
        const home = homeInScene(tables, c.state),
            fieldType = tables.find('home_fieldtype', r.field_type)
        requireFieldAccess(tables, c.state, 705)
        ensure(fieldType?.homeBuildingId && r.locate, 'Unknown field type or location')
        const buildId = fieldType.homeBuildingId,
            existing = home.builds.find(
                (build) =>
                    build.build_id === buildId &&
                    build.locate.block_id === r.locate.block_id &&
                    build.locate.anchor === r.locate.anchor,
            )
        if (existing) return existing
        const group = validatePlacement(tables, c.state, buildId, r.locate),
            maxGuid = [...home.builds, ...(home.storedBuilds ?? [])].reduce(
                (max, build) => Math.max(max, build.guid),
                0,
            ),
            guid = Math.max(home.nextBuildGuid || 1, maxGuid + 1)
        ensure(guid <= 0xffffffff, 'Home building GUID space exhausted')
        home.nextBuildGuid = guid + 1
        const build = {
            guid,
            build_id: buildId,
            build_type: group.type,
            status: 1,
            locate: { ...r.locate, direction: r.locate.direction ?? 0 },
            crop_info: {
                field_type: r.field_type,
                water_num: fieldType.waterMax,
                water_max: fieldType.waterMax,
            },
        }
        home.builds.push(build)
        recordFieldReclamation(tables, c.state, build)
        recordTaskCultivation(c, build, () => (cultivationGraphs ??= new TaskGraphs(tables)))
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return build
    })

    on('FieldClose', (c, r) => {
        const home = homeInScene(tables, c.state),
            build = field(tables, home, r.field_id)
        requireFieldAccess(tables, c.state, 157)
        ensure(
            !build.crop_info?.seed_id && !build.crop_info?.main_build_guid,
            'Planted farmland cannot be closed',
            ErrorCode.FieldCloseLimit,
        )
        home.builds = home.builds.filter((item) => item.guid !== build.guid)
        if (home.petPlantAfter) delete home.petPlantAfter[build.guid]
        if (home.cropOutcomes) delete home.cropOutcomes[build.guid]
        if (home.cropSowers) delete home.cropSowers[build.guid]
        clearPerennialRoot(c.state, build.guid)
        clearDnaTree(c.state, build.guid)
        clearFruitTreeStars(c.state, build.guid)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return { rewards: [] }
    })

    on('FieldPlant', (c, r) => {
        const home = homeInScene(tables, c.state)
        ensure(r.plant_info.length > 0 && r.plant_info.length <= 32, 'Invalid planting batch')
        const roots = batchFields(
            tables,
            home,
            r.plant_info.map((row) => row.build_guid),
        )
        if (r.is_pet) {
            let sown = 0
            for (const [index, row] of r.plant_info.entries()) {
                const build = roots[index]
                ensure(
                    !row.follower_build_guids?.length,
                    'Large crops cannot be planted by a farm worker',
                    ErrorCode.HomeSeedCanNotPlantByKibo,
                )
                if (sowFieldByPet(tables, c, home, build, row.seed_id)) sown++
            }
            if (sown) c.state.homeRevision = (c.state.homeRevision || 0) + 1
            return {}
        }
        const seen = new Set(),
            costs = new Map(),
            plantings = []
        for (const [index, row] of r.plant_info.entries()) {
            const build = roots[index]
            const config = seed(tables, row.seed_id, build.crop_info.field_type)
            const fields = cropFootprint(home, build, config, row.follower_build_guids, seen)
            growthSeconds(config)
            costs.set(row.seed_id, (costs.get(row.seed_id) || 0) + 1)
            plantings.push({ build, fields, config, itemId: row.seed_id })
        }
        spend(c.state, costs, 0, c.now)
        for (const planting of plantings) sow(tables, c, home, planting)
        recordSuccessfulTreePlantings(tables, c.state, plantings)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })

    on('FieldWater', (c, r) => {
        const home = homeInScene(tables, c.state)
        const build = field(tables, home, r.build_guid),
            house = waterField(tables, c, home, build, r.is_pet)
        if (house) {
            const prior = house.auto_info.water_target
            if (prior && prior !== build.guid) {
                const previous = home.builds.find((b) => b.guid === prior)?.crop_info
                if (previous?.water_pet === house.auto_info.water_pet) previous.water_pet = '0'
            }
            house.auto_info.water_target = build.guid
        }
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })

    on('WaterFinish', (c, r) => {
        const home = homeInScene(tables, c.state)
        // 6170 only stops a presentation. A closed field has nothing to stop.
        const build = field(tables, home, r.build_guid, true)
        if (!build) return {}
        if (r.is_pet) {
            // Match the operation started on this field, not whichever
            // worker would be nearest if a new action started now.
            const guid = build.crop_info?.water_pet
            if (!guid || guid === '0') return {}
            const house = home.builds.find(
                (b) => b.auto_info?.water_pet === guid && b.auto_info.water_target === build.guid,
            )
            if (house) house.auto_info.water_target = 0
            build.crop_info.water_pet = '0'
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
            return {}
        }
        if (build.crop_info?.is_player_water) {
            build.crop_info.is_player_water = false
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
        }
        return {}
    })

    on('FieldUnplant', (c, r) => {
        const home = homeInScene(tables, c.state),
            build = field(tables, home, r.u32)
        requireFieldAccess(tables, c.state, 156)
        ensure(build.crop_info?.seed_id, 'Farmland is empty', ErrorCode.HomeFieldNoCrop)
        const config = tables.find('home_seeds', build.crop_info.seed_id)
        ensure(config, 'Missing planted crop configuration', ErrorCode.HomeSeedIdNotInSeedConf)
        const rewards = String(config.cancelWithdraw ?? '')
            .split('|')
            .filter(Boolean)
            .map((text) => {
                const [itemtype, itemid, itemnum] = text.split('#').map(Number)
                ensure(
                    [itemtype, itemid, itemnum].every((n) => Number.isSafeInteger(n) && n > 0),
                    'Invalid crop removal refund configuration',
                    ErrorCode.GameConfig,
                )
                return { itemtype, itemid, itemnum }
            })
        const fields = linkedCropFields(home, build)
        const granted = rewards.length ? grantRewards(tables, c.state, rewards, 0, refundAcquisitionContext()) : []
        // Mirror HomeModule_Crop.RecordEradicateCrop for every linked cell.
        // This deadline belongs to the field GUID, not its crop or worker.
        const delay = homeConstant(
            tables,
            'HOME_CROP_ERADICATE_PLANT_COOLDOWN',
            farmPolicy?.eradicateFallbackSeconds ?? 60,
        )
        ensure(
            Number.isSafeInteger(delay) && delay >= 0 && Number.isSafeInteger(c.now + delay),
            'Invalid crop eradication cooldown',
            ErrorCode.GameConfig,
        )
        for (const target of fields) {
            clearCrop(home, target)
            if (delay) (home.petPlantAfter ??= {})[target.guid] = c.now + delay
            else if (home.petPlantAfter) delete home.petPlantAfter[target.guid]
        }
        clearPerennialRoot(c.state, build.guid)
        clearDnaTree(c.state, build.guid)
        clearFruitTreeStars(c.state, build.guid)
        if (home.cropOutcomes) delete home.cropOutcomes[build.guid]
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return { rewards: granted }
    })

    on('FieldHarvest', (c, r) => {
        const home = homeInScene(tables, c.state)
        return harvestField(tables, c, home, field(tables, home, r.build_guid), r.is_pet)
    })

    on('FieldHarvestList', (c, r) => {
        const home = homeInScene(tables, c.state)
        ensure(
            r.build_guids.length > 0 &&
                r.build_guids.length <= 256 &&
                new Set(r.build_guids).size === r.build_guids.length,
            'Invalid harvest batch',
        )
        // OnPlayerAttackCrop sends every crop the swing touched without looking
        // at its growth, so unripe and empty fields are skipped, not refused.
        const builds = batchFields(tables, home, r.build_guids).filter((build) =>
            cropRipe(tables, c.state, build, c.now),
        )
        return { results: builds.map((build) => harvestField(tables, c, home, build, r.is_pet)) }
    })
}
