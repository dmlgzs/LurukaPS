import { perennialDefinition } from './perennial-crops.js'
import { dnaTreeDefinition } from './dna-fruit-trees.js'
import { ErrorCode } from './error-codes.js'
import { scaleMaterialRewards } from './world-collection-multiplier-settings.js'
import { ensure } from './handlers/common.js'
import { ensureHome, ensureHomeFarmHouses } from './home.js'
import { farmWorkCandidates, findFarmWork } from './farm-work-context.js'
import { homeConstant } from './home-buffs.js'
import { playerIsInBattle } from './player-battle-state.js'
import { spend } from './inventory.js'
import { grantRewards } from './rewards.js'
import { recordWorkerFarmClaim } from './farm-harvest-progress.js'
import { farmSeedAllocator, findFarmSeedIndex } from './farm-seed-identities.js'

const seedSlots = 12 // pageHomeCropBox.refreshBoxes: boxNum = 12.
export function farmHouse(tables, state, guid) {
    const home = ensureHome(tables, state),
        build = home.builds.find((b) => b.guid === guid)
    const config = build && tables.find('home_building', build.build_id)
    ensure(
        build?.locate &&
            build.status === 1 &&
            tables.get('home_building_group').some((g) => g.groupId === config?.groupId && g.type === 16),
        'Farm house is not owned/ready',
        ErrorCode.BuildPetAutoWorkInvalid,
    )
    ensureHomeFarmHouses(tables, state)
    return build
}
function seedConfig(tables, id) {
    const item = tables.find('common_item', id)
    ensure(item, 'Missing seed item configuration', ErrorCode.HomeSeedIdNotInItemConf)
    ensure(item.type === 310, 'Item is not a seed', ErrorCode.HomeSeedTypeError)
    const config = tables.find('home_seeds', item.subId)
    ensure(config, 'Missing seed configuration', ErrorCode.HomeSeedIdNotInSeedConf)
    ensure(
        [1, 2, 3].includes(config.harvestType),
        'Perennial seed storage requires its dedicated lifecycle',
        ErrorCode.FunctionClosed,
    )
    if (config.harvestType === 2) perennialDefinition(tables, config)
    if (config.harvestType === 3) dnaTreeDefinition(tables, config)
    const size = String(config.homeItemSize).split('|').map(Number)
    ensure(
        size.length === 2 && size.every((n) => n > 0 && n <= 2),
        'Seed cannot be planted by a farm worker',
        ErrorCode.HomeSeedCanNotPlantByKibo,
    )
    return config
}
function amount(count) {
    ensure(Number.isInteger(count) && count > 0 && count <= 0xffffffff, 'Invalid seed count', ErrorCode.InvalidArgument)
}
function merge(list, items) {
    for (const item of items) {
        let target = list.find((x) => x.itemid === item.itemid && x.itemtype === item.itemtype)
        if (!target) {
            target = { ...item, itemnum: 0 }
            list.push(target)
        }
        ensure(target.itemnum + item.itemnum <= 0xffffffff, 'Farm storage quantity overflow', ErrorCode.InvalidArgument)
        target.itemnum += item.itemnum
    }
}
export function farmWorker(tables, state, field, slot) {
    const worker = findFarmWork(tables, state, field, slot)
    ensure(worker, 'No assigned farm worker for this field', ErrorCode.BuildPetAutoWorkInvalid)
    return worker
}
export function consumeFarmSeed(tables, state, house, id, count, { saved = false } = {}) {
    seedConfig(tables, id)
    const stacks = house.auto_info.seeds.filter((item) => item.itemid === id)
    ensure(
        stacks.reduce((n, item) => n + item.itemnum, 0) >= count,
        'Not enough seeds in the farm house',
        ErrorCode.SeedNumNotEnough,
    )
    if (saved) return
    for (const item of stacks) {
        const n = Math.min(item.itemnum, count)
        item.itemnum -= n
        count -= n
    }
    house.auto_info.seeds = house.auto_info.seeds.filter((item) => item.itemnum > 0)
}
// HomeStoreModule_Crop option bits: 2 is the reward panel's "receive seeds
// automatically" switch, 4 the seed box's high-star seed priority.
export const cropOption = { receiveSeeds: 2, highStarFirst: 4 }
const isSeed = (tables, item) => item.itemtype === 3 && tables.find('common_item', item.itemid)?.type === 310

export function storeFarmHarvest(tables, state, house, rewards, allocate) {
    let stored = rewards
    if ((state.home.cropOptions ?? 0) & cropOption.receiveSeeds) {
        const seeds = house.auto_info.seeds
        stored = rewards.filter((item) => {
            if (!isSeed(tables, item)) return true
            const moved = scaleMaterialRewards([item])[0]
            let target = seeds.find((entry) => entry.itemid === item.itemid)
            if (!target) {
                if (seeds.length >= seedSlots) return true
                allocate ??= farmSeedAllocator(state)
                target = { itemtype: 3, itemid: item.itemid, itemnum: 0, guid: allocate() }
                seeds.push(target)
            }
            if (target.itemnum + moved.itemnum > 0xffffffff) return true
            target.itemnum += moved.itemnum
            return false
        })
    }
    merge((house.auto_info.crops ??= []), stored)
}
function sowable(tables, item, fieldType) {
    if (!(item.itemnum > 0) || !isSeed(tables, item)) return null
    const config = tables.find('home_seeds', tables.find('common_item', item.itemid).subId)
    if (!config || ![1, 2, 3].includes(config.harvestType)) return null
    if (!String(config.fieldType).split('|').map(Number).includes(fieldType)) return null
    const size = String(config.homeItemSize).split('|').map(Number)
    return size.length === 2 && size.every((n) => n > 0 && n <= 2) ? config : null
}
// A sowing pet reports only the field: both client paths (HomePet._OnBoardCast
// and HomeModule_Pet.TryRunOffscreenFieldWork) send seed_id 0, so the server
// picks from the farm house. Box order decides unless high-star seeds go first.
export function chooseFarmSeed(tables, state, field, workers) {
    for (const worker of workers ?? farmWorkCandidates(tables, state, field, 'plant_pet')) {
        const options = (worker.house.auto_info.seeds ?? [])
            .map((item) => ({ item, config: sowable(tables, item, field.crop_info.field_type) }))
            .filter((entry) => entry.config)
        if ((state.home.cropOptions ?? 0) & cropOption.highStarFirst)
            options.sort((a, b) => b.config.cropStar - a.config.cropStar)
        if (options.length) return { ...worker, itemId: options[0].item.itemid }
    }
    return null
}
// PageHomeCenter opens the farm house and pet table pages from any scene and
// refuses to open during battle. Neither page checks for the home scene.
export function requireHomeManagement(c) {
    ensure(
        c.state.world.map_id === homeConstant(c.tables, 'HOME_ID') || !playerIsInBattle(c.state),
        'Home management is unavailable during battle',
        ErrorCode.PlayerInFight,
    )
}
export function claimFarmStorage(c, guid) {
    const house = farmHouse(c.tables, c.state, guid),
        items = house.auto_info.crops || []
    const exp = items
        .filter((item) => item.itemtype === 10 && item.itemid === 1003)
        .reduce((n, item) => n + item.itemnum, 0)
    const granted = items.length ? grantRewards(c.tables, c.state, scaleMaterialRewards(items)) : []
    if (items.length) recordWorkerFarmClaim(c.tables, c.state, house, items)
    house.auto_info.crops = []
    if (items.length) c.state.homeRevision = (c.state.homeRevision || 0) + 1
    return { reward: { rewards: granted }, home_exp: exp }
}
export function registerFarmStorage(on, tables) {
    const deposit = (c, buildGuid, items) => {
        requireHomeManagement(c)
        const house = farmHouse(tables, c.state, buildGuid),
            costs = new Map()
        ensure(items.length > 0 && items.length <= seedSlots, 'Invalid seed selection', ErrorCode.InvalidArgument)
        for (const item of items) {
            ensure(item.itemtype === 3, 'Invalid seed resource type', ErrorCode.HomeSeedTypeError)
            seedConfig(tables, item.itemid)
            amount(item.itemnum)
            costs.set(item.itemid, (costs.get(item.itemid) || 0) + item.itemnum)
        }
        const seeds = house.auto_info.seeds
        ensure(
            new Set([...seeds.map((x) => x.itemid), ...costs.keys()]).size <= seedSlots,
            'Farm seed store is full',
            ErrorCode.SeedStoreFull,
        )
        for (const [id] of costs)
            ensure(
                !c.state.player.sbag_infos.items.some(
                    (item) => item.itemid === id && item.itemnum > 0 && item.deadtime,
                ),
                'Timed seeds require expiry-preserving storage',
                ErrorCode.FunctionClosed,
            )
        spend(c.state, costs, 0, c.now)
        const allocate = farmSeedAllocator(c.state)
        for (const [id, count] of costs) {
            let target = seeds.find((item) => item.itemid === id)
            if (!target) {
                target = { itemtype: 3, itemid: id, itemnum: 0, guid: allocate() }
                seeds.push(target)
            }
            ensure(target.itemnum + count <= 0xffffffff, 'Farm seed count overflow', ErrorCode.InvalidArgument)
            target.itemnum += count
        }
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    }
    on('QuickOperateSeedStore', (c, r) => deposit(c, r.build_guid, r.items))
    on('OperateSeedStorehouse', (c, r) => {
        if (r.operate_type === 1) return deposit(c, r.build_guid, [r.seed])
        requireHomeManagement(c)
        ensure(r.operate_type === 2 && r.seed, 'Invalid seed store operation', ErrorCode.AutoWorkTypeInvaild)
        const house = farmHouse(tables, c.state, r.build_guid),
            item = house.auto_info.seeds.find(
                (x) =>
                    x.itemid === r.seed.itemid &&
                    (!r.seed.guid || r.seed.guid === '0' || String(x.guid) === String(r.seed.guid)),
            )
        amount(r.seed.itemnum)
        ensure(item && item.itemnum >= r.seed.itemnum, 'Not enough stored seeds', ErrorCode.SeedNumNotEnough)
        grantRewards(tables, c.state, [{ itemtype: 3, itemid: item.itemid, itemnum: r.seed.itemnum }])
        item.itemnum -= r.seed.itemnum
        house.auto_info.seeds = house.auto_info.seeds.filter((x) => x.itemnum > 0)
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })
    on('ExchangeSeedLoc', (c, r) => {
        requireHomeManagement(c)
        const seeds = farmHouse(tables, c.state, r.build_guid).auto_info.seeds
        const a = findFarmSeedIndex(seeds, r.guid),
            b = findFarmSeedIndex(seeds, r.target_guid)
        ;[seeds[a], seeds[b]] = [seeds[b], seeds[a]]
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return {}
    })
    on('GetAutoWorkCropReward', (c, r) => {
        requireHomeManagement(c)
        return claimFarmStorage(c, r.u32)
    })
}
