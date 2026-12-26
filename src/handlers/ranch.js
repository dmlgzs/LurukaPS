import { editPet } from '../roster-draft.js'
import { ErrorCode } from '../error-codes.js'
import { requirePetModel } from '../pet-model-eligibility.js'
import { ensure } from './common.js'
import { ensureHome } from '../home.js'
import { clearFarmPetSlots } from './farm-workers.js'
import { clearProductionPetSlots } from './production-workers.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { repairMountSelection, mountPayload } from '../mounts.js'
import {
    ranchAt,
    ranchCatalog,
    ranchWorkerLimit,
    ranchPetDrops,
    clearRanchPetSlots,
    settleRanches,
    drainRanchPending,
    newRanchProductionSlot,
} from '../ranch.js'
import { pickRanchDrops, storeRanchDrop } from '../ranch-claims.js'
import { ranchStoreItems } from '../ranch-items.js'
import { grantRewards } from '../rewards.js'
import { rewardSource } from '../reward-source.js'
import { playerIsInBattle } from '../player-battle-state.js'
import { homeHubStationAdmission, removeHomeHubStationPet } from '../home-hub.js'
import { createHash } from 'node:crypto'
import { isPreciseStationLocked } from '../home-station-lock.js'
import { detachDisplayedPet } from '../home-pet-show-state.js'
import { preparedSystemAccess } from '../system-access.js'
import { requireHomeManagement } from '../farm-storage.js'

function workReceipt(c, request) {
    if (!c.requestKey) return { repeated: false, commit() {} }
    const hash = (value) => createHash('sha256').update(value).digest('hex')
    const key = hash(c.requestKey),
        payload = hash(JSON.stringify(request)),
        rows = c.state.ranchWorkReceipts ?? []
    ensure(
        Array.isArray(rows) &&
            rows.every((row) => /^[a-f0-9]{64}$/.test(row?.key) && /^[a-f0-9]{64}$/.test(row?.payload)),
        'Invalid ranch work request receipts',
        ErrorCode.GameConfig,
    )
    const previous = rows.find((row) => row.key === key)
    ensure(
        !previous || previous.payload === payload,
        'Ranch work sequence reused with different payload',
        ErrorCode.InvalidPacket,
    )
    return {
        repeated: !!previous,
        commit() {
            c.state.ranchWorkReceipts = [...rows, { key, payload }].slice(-256)
        },
    }
}

export function ranchContext(c, block) {
    const map = ranchCatalog(c.tables).constants.get('HOME_ID')
    ensure(c.state.world.map_id === map, 'Ranch operation requires the home scene', ErrorCode.PlayerNotInHome)
    ensureHome(c.tables, c.state)
    return ranchAt(c.tables, c.state, block)
}
function ranchDispatchContext(c, block) {
    // Current HomeCenter06016d8c opens pageHomeRanchNew after system171.
    // PageHomeRanch.Check060172a8 also checks battle state, not HOME_ID.
    // Physical pickup/storage callers retain ranchContext's scene guard.
    ensure(!playerIsInBattle(c.state), 'Ranch management is unavailable during battle', ErrorCode.PlayerInFight)
    ensureHome(c.tables, c.state)
    const ranch = ranchAt(c.tables, c.state, block),
        system = c.tables.find('system_unlock', 171)
    ensure(
        system && [0, 1].includes(system.homeUnlock) && typeof system.unlockCondi === 'string',
        'Ranch system configuration unavailable',
        ErrorCode.GameConfig,
    )
    ensure(system.homeUnlock === 0, 'Ranch home-dependent unlock is not implemented', ErrorCode.FunctionClosed)
    const expression = system.unlockCondi.replaceAll(/\s/g, '')
    ensure(
        !expression.includes('||'),
        'Ranch alternative system condition is not implemented',
        ErrorCode.FunctionClosed,
    )
    const clauses = expression
        ? expression.split('&&').map((part) => {
              const text = part.startsWith('(') && part.endsWith(')') ? part.slice(1, -1) : part
              ensure(/^\d+(#\d+)+$/.test(text), 'Malformed ranch system unlock expression', ErrorCode.GameConfig)
              const args = text.split('#').map(Number),
                  [kind] = args
              ensure(
                  args.every((value) => Number.isSafeInteger(value) && value > 0),
                  'Invalid ranch system arguments',
                  ErrorCode.GameConfig,
              )
              ensure(
                  [2004, 12045].includes(kind),
                  'Ranch system condition is not implemented',
                  ErrorCode.FunctionClosed,
              )
              ensure(
                  args.length === (kind === 2004 ? 2 : 3),
                  'Invalid ranch system condition shape',
                  ErrorCode.GameConfig,
              )
              return args
          })
        : []
    // Retain the specific initial gate only before permanent state is prepared.
    let open = preparedSystemAccess(c.tables, c.state, 171)
    if (open === undefined) {
        ensure(
            typeof c.activityCatalog?.condition === 'function',
            'Ranch condition evaluator unavailable',
            ErrorCode.GameConfig,
        )
        open = clauses.every((args) => {
            const [kind, target] = args,
                value = c.activityCatalog.condition(args.join('|'), c.state)
            ensure(Number.isFinite(value), 'Invalid ranch system condition result', ErrorCode.GameConfig)
            return value >= (kind === 2004 ? target : 1)
        })
    }
    ensure(open, 'Ranch management system is locked', ErrorCode.SystemLock)
    return ranch
}
export function registerRanch(on, tables) {
    on('RanchGetStoreReward', (c, request) => {
        // ModuleHomeRanchReward claims storage from the remotely opened page.
        requireHomeManagement(c)
        ensureHome(tables, c.state)
        const ranch = ranchAt(tables, c.state, request.u32)
        ensure(ranch.stores.length > 0, 'Ranch storage is empty', ErrorCode.HomeRanchStoreIsNull)
        const rewards = grantRewards(tables, c.state, ranchStoreItems(tables, ranch.stores))
        ranch.stores = []
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return { rewards, src: rewardSource(tables, 'ranchStoreHarvest') }
    })
    on('RanchPetAutoGetReward', (c, request) => {
        const ranch = ranchContext(c, request.block_id)
        if (storeRanchDrop(tables, c.state, ranch, request.reward_guid))
            drainRanchPending(tables, c.state, ranch, c.now)
        return {}
    })
    on('RanchPlayerGetReward', (c, request) => {
        const ranch = ranchContext(c, request.block_id)
        const before = ranch.drops.length
        pickRanchDrops(tables, c.state, ranch, request)
        if (ranch.drops.length < before) drainRanchPending(tables, c.state, ranch, c.now)
        // Current response is ProtoNullRsp; the shared dispatcher sends actual
        // inventory/egg/ranch deltas before this pickup acknowledgement.
        return {}
    })
    on('RanchSetPetOption', (c, request) => {
        const receipt = workReceipt(c, request)
        if (receipt.repeated) return {}
        let ranch = ranchDispatchContext(c, request.block_id)
        const data = ranchCatalog(tables)
        ensure([1, 2].includes(request.work_type), 'Invalid ranch work role', ErrorCode.InvalidArgument)
        const producer = request.work_type === 1,
            slot = request.slot ?? 0
        ensure(
            Number.isSafeInteger(slot) &&
                (producer ? slot >= 1 && slot <= ranchWorkerLimit(tables, c.state) : slot === 0),
            'Ranch work slot is locked',
            ErrorCode.HomeRanchLvPosLimit,
        )
        let id = String(request.pet_guid ?? '0'),
            chosen = id === '0' ? null : c.state.pets.find((pet) => pet.guid === id)
        ensure(id === '0' || chosen, 'Ranch pet is not owned', ErrorCode.PetNotExist)
        const capacity = data.constants.get(
            producer ? 'HOME_PET_RANCH_PRODUCE_ATTRIBUTE' : 'HOME_PET_RANCH_HARVEST_ATTRIBUTE',
        )
        const existing = producer
            ? (ranch.product_pets.find((entry) => entry.slot === slot)?.pet_guid ?? '0')
            : ranch.harvest_pet
        // The producer page and the precision-locked collector's station page
        // send the selected GUID for cancellation. Exact sequence replays above
        // remain inert, including after a later successful re-assignment.
        if (chosen && existing === id && (producer || isPreciseStationLocked(tables, c.state, chosen))) {
            chosen = null
            id = '0'
        }
        let outHub = !!request.out_hub
        if (chosen) {
            requirePetModel(tables, chosen)
            ensure(
                !chosen.work_status || [1, 2, 5, 6, 7].includes(chosen.work_status),
                'Pet is working elsewhere',
                ErrorCode.PetIsWorking,
            )
            ensure(
                tables.find('pet_home_talent', chosen.config_id),
                'Missing ranch pet talent configuration',
                ErrorCode.GameConfig,
            )
            if (producer)
                ensure(
                    ranchPetDrops(tables, chosen).length,
                    'Pet cannot produce ranch items',
                    ErrorCode.BuildPetAutoWorkInvalid,
                )
            else
                ensure(
                    chosen.labor_infos?.some(
                        (info) =>
                            info.labor_id === data.constants.get('HOME_PET_RANCH_HARVEST_LABORTYPE') &&
                            info.labor_grade > 0,
                    ),
                    'Pet lacks ranch harvesting ability',
                    ErrorCode.BuildPetAutoWorkInvalid,
                )
            if (!producer) {
                const admission = homeHubStationAdmission(
                    c.state,
                    chosen.guid,
                    existing,
                    ranchWorkerLimit(tables, c.state, 'worker_max'),
                    outHub,
                )
                ensure(admission.allowed, 'Home hub worker capacity exceeded', ErrorCode.HomeRanchLvPosLimit)
                outHub = admission.outHub
            }
        }
        if (
            existing === id &&
            (!chosen ||
                (chosen.work_status === 6 && chosen.work_build === ranch.block_id && chosen.capacity_id === capacity))
        ) {
            receipt.commit()
            return {}
        }
        settleRanches(tables, c.state, c.now, c.randomInt)
        // Settlement owns a COW ranch branch; do not continue writing the old reference.
        ranch = c.state.home.ranches[request.block_id]
        if (existing !== '0' && existing !== chosen?.guid) {
            const previous = editPet(c.state, existing)
            ensure(previous, 'Missing previous ranch worker', ErrorCode.GameConfig)
            clearRanchPetSlots(c.state, existing)
            previous.work_status = producer || outHub ? 0 : 7
            previous.work_build = 0
            previous.capacity_id = 0
            if (producer || outHub) removeHomeHubStationPet(c.state, existing)
        }
        if (chosen) {
            clearFarmPetSlots(c.state, chosen.guid)
            detachDisplayedPet(c, chosen.guid)
            clearProductionPetSlots(c.state, chosen.guid, c.now)
            clearRanchPetSlots(c.state, chosen.guid)
            if (producer)
                c.state.home.stationPets = (c.state.home.stationPets ?? []).filter((guid) => guid !== chosen.guid)
            else {
                const stationed = (c.state.home.stationPets ??= [])
                if (!stationed.includes(chosen.guid)) stationed.push(chosen.guid)
            }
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
            if (c.state.world.mount === chosen.guid)
                Object.assign(c.state.world, { mount: '0', mount_status: 0, status: 0, status_arg: '0' })
            chosen.roulette_pos = 0
            chosen.work_status = 6
            chosen.work_build = ranch.block_id
            chosen.capacity_id = capacity
            // clearAllKiboLimitState uses an empty time to select a producer
            // slot. Harvesters are removed via the home hub instead.
            chosen.work_start_time = producer ? 0 : c.now
            if (producer) ranch.product_pets.push(newRanchProductionSlot(tables, c.state, chosen, slot, c.now))
            else ranch.harvest_pet = chosen.guid
            if (repairMountSelection(tables, c.state))
                c.pushBefore('CSProtoRideMountInfo', mountPayload(tables, c.state))
        }
        c.state.petRevision = (c.state.petRevision || 0) + 1
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        receipt.commit()
        return {}
    })
}
