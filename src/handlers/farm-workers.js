import { editPet } from '../roster-draft.js'
import { clearProductionPetSlots } from '../home-free-station.js'
import { workReceipt } from '../home-work-receipt.js'
import { isPreciseStationLocked } from '../home-station-lock.js'
import { ErrorCode } from '../error-codes.js'
import { registerFarmStorage, requireHomeManagement } from '../farm-storage.js'
import { farmWorkSlots } from '../farm-work-context.js'
import { ensureHome, ensureHomeFarmHouses } from '../home.js'
import { homeHubStationAdmission, removeHomeHubStationPet } from '../home-hub.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { repairMountSelection, mountPayload } from '../mounts.js'
import { detachWorkerMount } from './world.js'
import { ensure } from './common.js'
import { clearRanchPetSlots, ranchWorkerLimit } from '../ranch.js'
import { detachDisplayedPet } from '../home-pet-show-state.js'

export { farmWorkSlots }

export function clearFarmPetSlots(state, guid) {
    let changed = false
    for (const build of state.home?.builds ?? []) {
        // The growth clock and outcome were settled at 6116. Only detach
        // the interrupted animation, including after a move to another job.
        if (build.crop_info?.water_pet === guid) {
            build.crop_info.water_pet = '0'
            changed = true
        }
        for (const field of farmWorkSlots.values()) {
            if (build.auto_info?.[field] !== guid) continue
            build.auto_info[field] = '0'
            if (field === 'water_pet') build.auto_info.water_target = 0
            changed = true
        }
    }
    if (changed) {
        const chosen = editPet(state, guid)
        if (chosen) chosen.station_lock = false
    }
    return changed
}

export function registerFarmWorkers(on, tables) {
    registerFarmStorage(on, tables)
    const capacities = new Map(tables.get('home_labor_capacity').map((row) => [row.laborCapacityId, row]))
    on('ChoseAutoWorkPet', (c, r) => {
        // Current Req_ChoosePet writes outHub even when false. Legacy
        // requests without it retain their idempotent assignment semantics.
        const explicit = Object.hasOwn(r, 'out_hub') && r.pet_guid && r.pet_guid !== '0'
        const receipt = explicit ? workReceipt(c, r, 'farmWorkReceipts') : null
        if (receipt?.repeated) return {}
        requireHomeManagement(c)
        ensure((r.operate_type ?? 0) === 0, 'Unsupported farm dispatch operation', ErrorCode.InvalidProtoID)
        const home = ensureHome(tables, c.state),
            build = home.builds.find((item) => item.guid === r.build_guid)
        const config = build && tables.find('home_building', build.build_id)
        const group = config && tables.get('home_building_group').find((row) => row.groupId === config.groupId)
        ensure(build, 'Farm house is not owned', ErrorCode.HomeBuildGuidInvild)
        ensure(config, 'Farm house configuration is missing', ErrorCode.BuildConfNotFound)
        ensure(group, 'Farm house building group configuration is missing', ErrorCode.BuildGroupConfNotFound)
        ensure(group.type === 16, 'Building does not support farm dispatch', ErrorCode.BuildTypeNotMatch)
        ensure(build.locate && build.status === 1, 'Farm house is not owned/ready', ErrorCode.HomeBuildInvalidStatus)
        const field = farmWorkSlots.get(r.work_type),
            capacity = capacities.get(r.work_type)
        ensure(field, 'Unknown farm work slot', ErrorCode.InvalidArgument)
        ensure(capacity, 'Farm work slot configuration is missing', ErrorCode.GameConfig)
        ensureHomeFarmHouses(tables, c.state)
        const id = String(r.pet_guid ?? '0')
        let chosen = id === '0' ? null : editPet(c.state, id)
        ensure(id === '0' || chosen, 'Farm worker pet is not owned', ErrorCode.PetNotExist)
        if (chosen) {
            ensure(
                chosen.labor_infos?.some((info) => info.labor_id === capacity.laborType && info.labor_grade > 0),
                'Pet lacks required farming ability',
                ErrorCode.PetLaborNotMatch,
            )
            ensure(
                !chosen.work_status || [1, 2, 5, 6, 7].includes(chosen.work_status),
                'Pet is working elsewhere',
                ErrorCode.PetIsWorking,
            )
            if (chosen.work_status === 1 || chosen.work_status === 2) {
                const source = home.builds.find((b) => b.guid === chosen.work_build)
                ensure(
                    source?.locate && source.station_pet_guid === chosen.guid,
                    'Production worker record is inconsistent',
                    ErrorCode.GameConfig,
                )
                // PageStation allows a transfer unless a running recipe explicitly needs its worker.
                if (chosen.work_status === 2)
                    ensure(
                        !source.product?.some((job) => tables.find('products', job.product_id)?.isNeedPet),
                        'Current production requires this worker',
                        ErrorCode.PetIsWorking,
                    )
            }
            if (chosen.work_status === 5)
                ensure(
                    home.builds.some(
                        (item) =>
                            item.guid === chosen.work_build &&
                            [...farmWorkSlots.values()].some((slot) => item.auto_info?.[slot] === chosen.guid),
                    ),
                    'Field worker record is inconsistent',
                    ErrorCode.GameConfig,
                )
        }
        const oldId = build.auto_info[field] ?? '0'
        let outHub = !!r.out_hub
        if (!chosen && oldId === '0') return {}
        if (
            chosen &&
            oldId === chosen.guid &&
            chosen.work_status === 5 &&
            chosen.work_build === build.guid &&
            chosen.capacity_id === r.work_type
        ) {
            if (!explicit || !isPreciseStationLocked(tables, c.state, chosen)) return {}
            chosen = null
        }
        if (chosen) {
            const admission = homeHubStationAdmission(
                c.state,
                chosen.guid,
                oldId,
                ranchWorkerLimit(tables, c.state, 'worker_max'),
                outHub,
            )
            ensure(admission.allowed, 'Home-hub pet slots are full', ErrorCode.HomeHubFull)
            outHub = admission.outHub
            if (chosen.work_status === 1 || chosen.work_status === 2)
                clearProductionPetSlots(c.state, chosen.guid, c.now)
            clearFarmPetSlots(c.state, chosen.guid)
            detachDisplayedPet(c, chosen.guid)
            clearRanchPetSlots(c.state, chosen.guid)
        }
        if (oldId !== '0' && oldId !== chosen?.guid) {
            const old = editPet(c.state, oldId)
            ensure(old, 'Saved farm worker is missing', ErrorCode.GameConfig)
            clearFarmPetSlots(c.state, oldId)
            old.work_status = outHub ? 0 : 7
            old.work_build = 0
            old.capacity_id = 0
            if (outHub) removeHomeHubStationPet(c.state, oldId)
        }
        build.auto_info[field] = chosen?.guid ?? '0'
        if (chosen) {
            const station = (home.stationPets ??= [])
            if (!station.includes(chosen.guid)) station.push(chosen.guid)
            const bound = c.state.player.heros_info.heros.filter((hero) => hero.pet_id === chosen.guid)
            for (const hero of bound) hero.pet_id = '0'
            if (bound.length || (chosen.hero_id && chosen.hero_id !== '0')) {
                chosen.hero_id = '0'
                reconcileFormationPets(c.state)
                c.pushBefore('CSProtoSyncPlayerData', {
                    heros_info: c.state.player.heros_info,
                    group_mgrs: c.state.player.group_mgrs,
                })
            }
            detachWorkerMount(c, chosen)
            chosen.work_status = 5 // PSWST_FIELD_WORK, distinct from home-center idle (7).
            chosen.work_build = build.guid
            chosen.capacity_id = r.work_type
            if (repairMountSelection(tables, c.state))
                c.pushBefore('CSProtoRideMountInfo', mountPayload(tables, c.state))
        }
        c.state.petRevision = (c.state.petRevision || 0) + 1
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        receipt?.commit()
        return {}
    })
}
