import { ensureHome, ensureHomeCanteens, ensureHomeFarmHouses, refreshAutoBuildShortcut } from '../home.js'
import { validatePlacement } from '../home-grid.js'
import { ensure } from './common.js'
import { allocateHomeGuid } from '../home-identities.js'
import { ensureHomeDormitories, syncDormResidents, activeDormVisit } from '../home-dorm.js'
import { detachDisplayedPet, displayedPetGuid } from '../home-pet-show-state.js'
import { syncBattle } from '../battle.js'
import { homeBuildingLevel, selectHomeBuildingLevel } from '../home-building-levels.js'
import { ErrorCode } from '../error-codes.js'
import { syncElementStorage } from '../element-storage.js'
import { petByGuid } from '../roster-draft.js'
import { readCanteenFoodLedger } from '../canteen-food-ledger.js'
import { claimProductionStock } from '../production-claims.js'
import { completed } from '../production.js'
import { claimCollectionStock, collectionClaimTargets } from '../collection-claims.js'
import { displayRewards } from '../reward-display.js'
import { rewardSource } from '../reward-source.js'

function requireEmptyCanteen(c, home, build) {
    // PageHomePlayerEditNew checks stock and in-flight meals separately.
    // The last serving is already absent from foods when the pet starts eating.
    const canteen = build.pet_canteen
    if (canteen)
        ensure(
            !readCanteenFoodLedger(c.tables, canteen).size,
            'Remove food before storing the canteen',
            ErrorCode.HomeBuildCannotUnlocate,
        )
    const serving = Object.values(home.automation?.labor ?? {}).some((row) => row.meal?.buildGuid === build.guid)
    const legacy = canteen?.pets?.some(
        (row) => petByGuid(c.state, String(row.pet_guid ?? row))?.canteen_id === build.guid,
    )
    ensure(!serving && !legacy, 'A pet is eating at this canteen', ErrorCode.CanteenIsRunning)
}
function inactive(build) {
    return build.status === 1 && !build.product?.length && unoccupied(build)
}
function unoccupied(build) {
    return (
        ![build.auto_info?.plant_pet, build.auto_info?.water_pet, build.auto_info?.harvest_pet].some(
            (guid) => guid && guid !== '0',
        ) &&
        (!build.station_pet_guid || build.station_pet_guid === '0') &&
        !(build.hatch?.hatch_infos || []).some((x) => x.egg_guid) &&
        !(build.batch_hatch?.slots || []).some((x) => x.egg_guid)
    )
}
// 6106 can confirm completed work, never cancel unfinished work or hatch eggs.
function collectBeforeStorage(c, build, type) {
    const guid = build.guid
    const jobs = c.state.home.productionJobs?.[guid] ?? []
    if (jobs.length) {
        ensure(
            type !== 12 && jobs.every((job) => job.kind !== 'hatch' && completed(job, c.now) === job.count),
            'Building is busy',
            ErrorCode.HomeBuildInvalidStatus,
        )
        return claimProductionStock(c, { guid, is_all: true }).reward
    }
    if (type === 24) {
        const stock = claimCollectionStock(c, collectionClaimTargets(c.state, [guid]), {
            allowEmpty: true,
            requireAll: true,
        })
        const rewards = stock.get(type)
        if (rewards?.length) return { rewards, src: rewardSource(c.tables, 'collectionHarvest') }
    }
}
export function registerBuildingPlacement(on, tables) {
    const placeBuild = (c, r) => {
        const home = ensureHome(tables, c.state)
        home.storedBuilds ??= []
        let build = r.guid
            ? home.builds.find((b) => b.guid === r.guid) || home.storedBuilds.find((b) => b.guid === r.guid)
            : null
        ensure(!r.guid || build, 'Building instance not owned')
        const id = r.build_id || build?.build_id
        ensure(id && (!build || build.build_id === id), 'Building identity mismatch')
        const inventory = home.inventory.find((x) => x.build_id === id)
        ensure(inventory?.unlock, 'Building not unlocked or owned')
        const requestedLevel = r.build_level ?? 0
        ensure(
            Number.isSafeInteger(requestedLevel) && requestedLevel >= 0 && requestedLevel <= 0xffffffff,
            'Invalid requested home building level',
            ErrorCode.InvalidArgument,
        )
        if (build)
            ensure(
                !requestedLevel || homeBuildingLevel(tables, build) === requestedLevel,
                'Requested level does not match the owned building instance',
                ErrorCode.InvalidArgument,
            )
        const placed = !!build && home.builds.includes(build)
        ensure(placed || inventory.used_num < inventory.total_num, 'No building in inventory')
        const group = validatePlacement(tables, c.state, id, r.locate, placed ? build.guid : 0)
        let level = build && homeBuildingLevel(tables, build)
        if (!build) ({ build, level } = selectHomeBuildingLevel(tables, home, inventory, requestedLevel))
        if (build) ensure(inactive(build), 'Building is busy')
        if (!build) {
            const guid = allocateHomeGuid(home)
            build = { guid, build_id: id, build_type: group.type, build_level: level, status: 1 }
        }
        build.locate = { ...r.locate, direction: r.locate.direction ?? 0 }
        if (!placed) {
            home.storedBuilds = home.storedBuilds.filter((b) => b.guid !== build.guid)
            home.builds.push(build)
            inventory.used_num++
            refreshAutoBuildShortcut(home, id)
        }
        ensureHomeCanteens(tables, c.state)
        ensureHomeFarmHouses(tables, c.state)
        ensureHomeDormitories(tables, c.state)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        if (group.type === 17) syncElementStorage(tables, c.state)
        if (group.type === 65) syncBattle({ ...c, tables, push: c.pushBefore })
        // The direct6105 ACK bypasses the home6102 presenter. Apply the same
        // resolved level without rewriting a legacy instance just to reply.
        return { ...build, build_level: level }
    }
    on('BuildLocate', placeBuild)
    on('BuildCreate', placeBuild)
    on('BuildUnlocate', (c, r) => {
        let home = ensureHome(tables, c.state),
            build = home.builds.find((b) => b.guid === r.guid)
        ensure(build, 'Building instance not owned', ErrorCode.HomeNoBuild)
        const config = tables.find('home_building', build.build_id)
        ensure(config, 'Missing building configuration', ErrorCode.BuildConfNotFound)
        const group = tables.get('home_building_group').find((g) => g.groupId === config.groupId)
        // CheckUnLocate tests the crop before the general storage flag.
        if (group?.type === 15)
            ensure(
                !build.crop_info?.seed_id && !build.crop_info?.main_build_guid,
                'Planted farmland cannot be stored',
                ErrorCode.HomeFieldHasCrop,
            )
        ensure(group?.isStorable === 1, 'Building cannot be stored', ErrorCode.HomeBuildCannotUnlocate)
        ensure([1, 4].includes(build.status) && unoccupied(build), 'Building is busy', ErrorCode.HomeBuildInvalidStatus)
        if (c.worldGridActive || r.view_info) {
            const reward = collectBeforeStorage(c, build, group.type)
            // Production work reconciliation can replace the entire home draft.
            home = c.state.home
            build = home.builds.find((b) => b.guid === r.guid)
            if (reward?.rewards.length)
                c.push('SCProtoHomeBuildUnlocateRewardNtf', {
                    ...reward,
                    rewards: displayRewards(tables, reward.rewards),
                })
        }
        ensure(build && inactive(build), 'Building is busy', ErrorCode.HomeBuildInvalidStatus)
        if (group.type === 6) requireEmptyCanteen(c, home, build)
        ensure(activeDormVisit(tables, c.state)?.build_guid !== build.guid, 'Cannot store the dormitory being visited')
        const inventory = home.inventory.find((x) => x.build_id === build.build_id)
        ensure(inventory && inventory.used_num > 0, 'Invalid building inventory')
        // LOCAL storage cleanup: keep the pet, clear the scene-only display
        // relationship. Official stored-showcase retention remains unverified.
        const shown = displayedPetGuid(build)
        if (shown !== '0' && detachDisplayedPet(c, shown)) c.state.petRevision = (c.state.petRevision ?? 0) + 1
        inventory.used_num--
        refreshAutoBuildShortcut(home, build.build_id)
        home.builds = home.builds.filter((b) => b.guid !== r.guid)
        home.storedBuilds ??= []
        const stored = { ...build }
        if (stored.dorm) {
            stored.dorm = { ...stored.dorm, hero_ids: [], dorm_heros: [] }
            syncDormResidents(c.state)
            c.pushBefore('CSProtoSyncPlayerData', { heros_info: c.state.player.heros_info })
        }
        delete stored.locate
        home.storedBuilds.push(stored)
        if (group.type === 17) syncElementStorage(tables, c.state)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })
}
