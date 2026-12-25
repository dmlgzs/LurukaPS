import { editPet } from '../roster-draft.js'
import { ErrorCode } from '../error-codes.js'
import { requirePetModel } from '../pet-model-eligibility.js'
import { ensureHome } from '../home.js'
import { homeHubStationAdmission, removeHomeHubStationPet } from '../home-hub.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { repairMountSelection, mountPayload } from '../mounts.js'
import { clearFarmPetSlots } from './farm-workers.js'
import { ensure, pet } from './common.js'
import { clearRanchPetSlots, ranchWorkerLimit } from '../ranch.js'
import { collectionStation, stopCollection } from '../home-collection.js'
import { playerIsInBattle } from '../player-battle-state.js'
import { detachDisplayedPet } from '../home-pet-show-state.js'
import { isFreeStation, markPreciseStation } from '../home-free-station.js'

export function clearProductionPetSlots(state, guid, now) {
    let cleared = false
    for (const build of state.home?.builds ?? [])
        if (build.station_pet_guid === guid) {
            build.station_pet_guid = '0'
            stopCollection(build, state, now)
            cleared = true
        }
    if (cleared) {
        const chosen = editPet(state, guid)
        if (chosen) chosen.station_lock = false
    }
}

export function registerProductionWorkers(on, tables) {
    on('PetStationed', (c, r) => {
        const home = ensureHome(tables, c.state)
        // HomeCenter opens production and collection management with an owned
        // building GUID from other scenes (06029822 / 06013248). Physical
        // HOME_ID presence is not part of either management request contract.
        // Despite its name, build_type carries PSWST_HOME_REST/HOME_WORK here.
        ensure(
            [1, 2].includes(r.build_type) && !r.sub_work_type,
            'Unsupported production dispatch operation',
            ErrorCode.InvalidProtoID,
        )
        const build = home.builds.find((entry) => entry.guid === r.build_guid)
        const collection = collectionStation(tables, build)
        const station = collection ?? (build && tables.find('home_building_production', build.build_id))
        ensure(
            build?.locate && [1, 4].includes(build.status) && station && [2, 8, 10, 12, 24].includes(build.build_type),
            'Production building is not owned or ready',
            collection ? ErrorCode.CollectBuildNotExist : ErrorCode.BuildProductConfNotFound,
        )
        // PageProduct.check forbids battle. Current HomeConst06006157 routes
        // production group21 to PageProductAccessoryNew (Check060169c9 checks
        // system8); PageHomeCollection.Check validates owned collection data.
        // Do not copy the old page's battle rule to those separate pages.
        // Formation locks still apply in Game.dispatch.
        ensure(
            collection || station.groupId === 21 || !playerIsInBattle(c.state),
            'Production management is unavailable during battle',
            ErrorCode.PlayerInFight,
        )
        ensure(
            !collection || r.build_type === 1,
            'Home collection requires HOME_REST dispatch',
            ErrorCode.InvalidProtoID,
        )
        const id = String(r.pet_guid ?? '0')
        const current = String(build.station_pet_guid ?? '0')
        // Picking the pet that is only working here freely pins it instead.
        if (id !== '0' && id === current && isFreeStation(c.state, build.guid, current)) {
            markPreciseStation(c.state, build.guid)
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
            return {}
        }
        markPreciseStation(c.state, build.guid)
        const chosen = id === '0' || id === current ? null : pet(c.state, id)
        let outHub = !!r.out_hub
        if (chosen) {
            requirePetModel(tables, chosen)
            const labor = String(station.laborType).split('|').map(Number)
            ensure(
                chosen.labor_infos?.some((entry) => labor.includes(entry.labor_id) && entry.labor_grade > 0),
                'Pet lacks required production ability',
                ErrorCode.PetLaborNotMatch,
            )
            // All supported production/collection stations share PageStation's
            // pet_home_talent filter. Combat bodyType is a different size domain.
            const talent = tables.find('pet_home_talent', chosen.config_id)
            ensure(talent, 'Pet home configuration is missing', ErrorCode.PetHomeConfNotExist)
            const size = talent.sizeType
            ensure(
                Number.isSafeInteger(size) && tables.get('pet_home_size').some((row) => row.sizeType === size),
                'Pet home size configuration is malformed',
                ErrorCode.GameConfig,
            )
            ensure(
                String(station.petSize).split('|').map(Number).includes(size),
                'Pet size is not supported by this station',
                ErrorCode.InvalidArgument,
            )
            ensure(!chosen.work_status || [1, 2, 5, 6, 7].includes(chosen.work_status), 'Pet is working elsewhere')
            ensure(!r.source_build || chosen.work_build === r.source_build, 'Pet source building does not match')
            const admission = homeHubStationAdmission(
                c.state,
                chosen.guid,
                current,
                ranchWorkerLimit(tables, c.state, 'worker_max'),
                outHub,
            )
            ensure(admission.allowed, 'Home-hub pet slots are full', ErrorCode.HomeHubFull)
            outHub = admission.outHub
        }
        if (current !== '0') {
            stopCollection(build, c.state, c.now)
            const old = pet(c.state, current)
            old.work_status = outHub ? 0 : 7
            old.work_build = 0
            old.capacity_id = 0
            old.station_lock = false
            if (outHub) removeHomeHubStationPet(c.state, old.guid)
        }
        build.station_pet_guid = chosen?.guid ?? '0'
        if (chosen) {
            clearProductionPetSlots(c.state, chosen.guid, c.now)
            detachDisplayedPet(c, chosen.guid)
            clearRanchPetSlots(c.state, chosen.guid)
            clearFarmPetSlots(c.state, chosen.guid)
            build.station_pet_guid = chosen.guid
            const stationed = (home.stationPets ??= [])
            if (!stationed.includes(chosen.guid)) stationed.push(chosen.guid)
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
            if (c.state.world.mount === chosen.guid) {
                c.state.world.mount = '0'
                c.state.world.mount_status = 0
                c.state.world.status = 0
                c.state.world.status_arg = '0'
            }
            chosen.roulette_pos = 0
            chosen.work_status = build.status === 4 ? 2 : 1
            chosen.work_build = build.guid
            chosen.capacity_id = collection ? station.petCapacity : station.petHomeAttribute
            if (repairMountSelection(tables, c.state))
                c.pushBefore('CSProtoRideMountInfo', mountPayload(tables, c.state))
        }
        c.state.petRevision = (c.state.petRevision || 0) + 1
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })
}
