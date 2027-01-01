import { buildableOutdoors } from './home-grid.js'
import { homeWishlistPresentation } from './home-wishlist.js'
import { initializeHomeClock } from './home-time.js'
import { productionFormulas } from './production-limits.js'
import { recentProduction } from './recent-production.js'
import { ErrorCode } from './error-codes.js'
import { homeBuildingGroup } from './home-building-availability.js'
import { homeHubPayload } from './home-hub.js'
import { reconcileHomeExperience } from './home-experience.js'
import { reconcileHomeStage } from './home-stage.js'
import { technologyPayload } from './technology.js'
import { homeTreePayload } from './home-tree.js'
import { ranchPayloads } from './ranch.js'
import { worldCollectionPayloads } from './world-collection.js'
import { ensureCollectionData, homeCollectionPresentation } from './home-collection.js'
import { ensure } from './handlers/common.js'
import { dormPayload } from './home-dorm.js'
import { defaultHomeBuildings } from './home-default-placement.js'
import { homeBuildingPresentation } from './home-building-presentation.js'
import { withBuildingItems } from './home-building-bag.js'
import { cropStagePresentation } from './home-automation.js'
import { requestHeaderWrite, requestStateWrite } from './request-writes.js'
import { editStatePath } from './borrowed-state.js'
export function ensureHome(tables, state) {
    if (state.home) {
        reconcileHomeExperience(tables, state)
        reconcileHomeStage(tables, state)
        return state.home
    }
    const defaults = defaultHomeBuildings(tables)
    state.home = {
        name: Buffer.from('我的家园').toString('base64'),
        level: 1,
        exp: 0,
        inventory: defaults.inventory,
        builds: defaults.builds,
        shortcuts: [],
        wishlist: [],
        nextBuildGuid: defaults.nextBuildGuid,
        nextWishUid: 1,
    }
    ensureCollectionData(state)
    reconcileHomeExperience(tables, state)
    reconcileHomeStage(tables, state)
    state.homeRevision = (state.homeRevision || 0) + 1
    return state.home
}

export function ensureHomeCanteens(tables, state) {
    const home = ensureHome(tables, state)
    let changed = false
    for (const build of home.builds) {
        const config = tables.find('home_building', build.build_id)
        const group = config && homeBuildingGroup(tables, config.groupId)
        if (group?.type !== 6 || build.pet_canteen) continue
        // The client only creates HomeBuildSatiety for type-6 builds carrying
        // pet_canteen. Without this empty object it reports capacity 0/0.
        build.pet_canteen = {
            pets: [],
            food_value: 0,
            foods: [],
            food_extra_ids: [],
            food_extra_values: [],
        }
        changed = true
    }
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
export function ensureHomeFarmHouses(tables, state) {
    return reconcileFarmHouses(tables, state, ensureHome(tables, state))
}
// The login snapshot can omit the plot type and water capacity even
// for a placed field. The client looks up its type by building ID.
function restoreFieldDefaults(tables, build, crop) {
    if (crop.field_type && crop.water_max) return false
    const config = tables.get('home_fieldtype').find((row) => row.homeBuildingId === build.build_id)
    if (!config || (crop.field_type && crop.field_type !== config.id)) return false
    if (!crop.field_type) crop.field_type = config.id
    if (!crop.water_max) crop.water_max = config.waterMax
    return true
}
function reconcileFarmHouses(tables, state, home) {
    let changed = false,
        watering,
        targets
    for (const build of [...home.builds, ...(home.storedBuilds ?? [])]) {
        const crop = build.crop_info
        if (crop && restoreFieldDefaults(tables, build, crop)) changed = true
        // GetIsNeedWater hides the watering action when a newly sown root
        // still carries the full water value of its former empty plot.
        if (
            crop?.state === 1 &&
            crop.seed_id &&
            !crop.state_finish_time &&
            crop.water_max > 0 &&
            crop.water_num === crop.water_max
        ) {
            crop.water_num = 0
            changed = true
        }
        if (crop?.seed_id && crop.water_pet && crop.water_pet !== '0' && build.locate)
            (watering ??= new Map()).set(build.guid, crop.water_pet)
        if (build.auto_info) {
            if (build.auto_info.water_target) (targets ??= []).push(build)
            continue
        }
        const config = tables.find('home_building', build.build_id)
        const group = config && homeBuildingGroup(tables, config.groupId)
        if (group?.type !== 16) continue
        // CBT3 HomeBuildData.Populate calls HomeBuildAutoData.Populate without
        // a null check for field houses. An unstaffed house still needs this
        // empty message in both placement replies and home snapshots.
        build.auto_info = {
            plant_pet: '0',
            water_pet: '0',
            harvest_pet: '0',
            seeds: [],
            crops: [],
            got_crops: [],
            water_target: 0,
            slot_satiety_reduce: [],
        }
        changed = true
    }
    // HomePet._RefreshCropTarget dereferences every nonzero target. Uprooting,
    // harvesting or retiring a field can end watering before its finish packet.
    if (targets)
        for (const house of targets) {
            const info = house.auto_info
            if (house.locate && info.water_pet && watering?.get(info.water_target) === info.water_pet) continue
            house.auto_info = { ...info, water_target: 0 }
            changed = true
        }
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
// Only payloads need the 6102 PetEatInfo list. The durable reservations
// already live under their worker, including the remaining recovery.
function eatingWorkers(home) {
    const tables = new Map()
    for (const [pet_guid, record] of Object.entries(home.automation?.labor ?? {})) {
        if (!record.meal) continue
        const { buildGuid, foodId, start, finish } = record.meal
        if (!tables.has(buildGuid)) tables.set(buildGuid, [])
        tables.get(buildGuid).push({ pet_guid, food_id: foodId, last_time: start, finish_time: finish })
    }
    return tables
}
export function homePayload(tables, state, entryTime) {
    const h = ensureHome(tables, state)
    if (entryTime !== undefined) initializeHomeClock(tables, state, entryTime)
    ensureCollectionData(state)
    reconcileFarmHouses(tables, state, h)
    // dormPayload initializes the placed instances before projection.
    const dorm = dormPayload(tables, state)
    // The CBT3 client's getBeltItems starts zero-filling at #list, overwriting
    // the last entry unless the wire list already has the full slot count.
    const shortcutSlots = Math.max(
        ...tables
            .get('game')
            .filter((row) => row.title === 'HOME_BELT_NUM_PC' || row.title === 'HOME_BELT_NUM_MOBILE')
            .map((row) => Number(row.value)),
    )
    ensure(Number.isInteger(shortcutSlots) && shortcutSlots > 0, 'Invalid home shortcut capacity', ErrorCode.GameConfig)
    const technology = technologyPayload(tables, state),
        tree = homeTreePayload(tables, state),
        eating = eatingWorkers(h),
        homeBuilds = [
            ...h.builds.map((build) => {
                const pets = eating.get(build.guid)
                if (pets && build.pet_canteen) return { ...build, pet_canteen: { ...build.pet_canteen, pets } }
                return cropStagePresentation(tables, state, homeCollectionPresentation(tables, state, build))
            }),
            ...ranchPayloads(tables, state),
            ...worldCollectionPayloads(state),
        ]
    const payload = homeBuildingPresentation(tables, state, {
        technology,
        tree,
        home_lv: h.stage,
        home_name: h.name,
        ...h.clock,
        builds: h.inventory,
        home_builds: homeBuilds,
        dorm,
        shortcut_bars: h.shortcuts.map((bar) => ({
            ...bar,
            item_id: Array.from(
                { length: Math.max(shortcutSlots, bar.item_id.length) },
                (_, index) => bar.item_id[index] ?? 0,
            ),
        })),
        ...homeWishlistPresentation(tables, state),
        formula: productionFormulas(tables, state),
        recent_products: recentProduction(tables, h),
        home_hub: homeHubPayload(tables, state, homeBuilds),
        home_level_new_base: { level: h.level, exp: h.exp, option_setting: h.cropOptions || 0 },
    })
    return withBuildingItems(tables, payload)
}

function addShortcut(home, type, id) {
    let bar = home.shortcuts.find((entry) => entry.type === type)
    if (!bar) {
        bar = { type, item_id: [] }
        home.shortcuts.push(bar)
    }
    if (bar.item_id.includes(id)) return false
    const empty = bar.item_id.findIndex((item) => item <= 0)
    if (empty >= 0) bar.item_id[empty] = id
    else if (bar.item_id.length < 32) bar.item_id.push(id)
    else return false
    return true
}

export function refreshAutoBuildShortcut(home, id) {
    const available = home.inventory.find((building) => building.build_id === id)
    const autoIds = (home.autoBuildShortcutIds ??= [])
    const bar = home.shortcuts.find((entry) => entry.type === 1)
    if (available?.unlock && available.total_num > available.used_num) {
        if (!home.suppressedBuildShortcuts?.includes(id) && addShortcut(home, 1, id)) autoIds.push(id)
    } else if (autoIds.includes(id)) {
        if (bar) bar.item_id = bar.item_id.map((item) => (item === id ? 0 : item))
        home.autoBuildShortcutIds = autoIds.filter((item) => item !== id)
    }
}

export function refreshAutoCropShortcut(tables, state, id) {
    const item = tables.find('common_item', id)
    if (!item || item.type !== 310 || !tables.get('home_seeds').some((seed) => seed.id === item.subId)) return false
    ensureHome(tables, state)
    const home = editStatePath(state, ['home'])
    editStatePath(state, ['home', 'shortcuts'])
    const index = home.shortcuts.findIndex((entry) => entry.type === 2)
    if (index >= 0) {
        editStatePath(state, ['home', 'shortcuts', index])
        editStatePath(state, ['home', 'shortcuts', index, 'item_id'])
    }
    const count = state.player.sbag_infos.items
        .filter((entry) => entry.itemid === id)
        .reduce((sum, entry) => sum + entry.itemnum, 0)
    home.autoCropShortcutIds ??= []
    const autoIds = editStatePath(state, ['home', 'autoCropShortcutIds'])
    const bar = home.shortcuts.find((entry) => entry.type === 2)
    if (count > 0) {
        if (home.suppressedCropShortcuts?.includes(id) || !addShortcut(home, 2, id)) return false
        autoIds.push(id)
    } else if (autoIds.includes(id)) {
        if (bar) bar.item_id = bar.item_id.map((entry) => (entry === id ? 0 : entry))
        home.autoCropShortcutIds = autoIds.filter((entry) => entry !== id)
    } else return false
    state.homeRevision = (state.homeRevision || 0) + 1
    return true
}

export function pruneAutoCropShortcuts(state) {
    const home = state.home
    if (!home?.autoCropShortcutIds?.length) return
    const owned = new Set(state.player.sbag_infos.items.filter((item) => item.itemnum > 0).map((item) => item.itemid))
    const removed = home.autoCropShortcutIds.filter((id) => !owned.has(id))
    if (!removed.length) return
    const bar = home.shortcuts.find((entry) => entry.type === 2)
    if (bar) bar.item_id = bar.item_id.map((id) => (removed.includes(id) ? 0 : id))
    home.autoCropShortcutIds = home.autoCropShortcutIds.filter((id) => owned.has(id))
    state.homeRevision = (state.homeRevision || 0) + 1
    requestHeaderWrite(state, 'home')
    requestStateWrite(state, 'homeRevision')
    return true
}

export function reconcileHomeCropShortcuts(tables, state) {
    ensureHome(tables, state)
    const ids = new Set([
        ...state.player.sbag_infos.items.map((entry) => entry.itemid),
        ...(state.home.autoCropShortcutIds ?? []),
    ])
    for (const id of ids) refreshAutoCropShortcut(tables, state, id)
}

export function reconcileHomeBuildShortcuts(tables, state) {
    const home = ensureHome(tables, state)
    if (home.buildShortcutVersion === 2) return
    if (home.buildShortcutVersion === 1) {
        const bar = home.shortcuts.find((entry) => entry.type === 1)
        if (bar) {
            bar.item_id = bar.item_id.map((id) => {
                const building = home.inventory.find((entry) => entry.build_id === id)
                return building?.unlock && building.total_num > building.used_num ? id : 0
            })
            home.autoBuildShortcutIds = bar.item_id.filter((id) => id > 0)
        }
    }
    for (const building of home.inventory)
        if (
            building.unlock &&
            building.total_num > building.used_num &&
            tables.find('home_building', building.build_id) &&
            buildableOutdoors(tables.find('home_building', building.build_id))
        )
            refreshAutoBuildShortcut(home, building.build_id)
    home.buildShortcutVersion = 2
    state.homeRevision = (state.homeRevision || 0) + 1
}

export function addHomeBuildings(tables, state, id, count) {
    const config = tables.find('home_building', id)
    ensure(config, 'Unknown building reward', ErrorCode.BuildConfNotFound)
    const home = ensureHome(tables, state)
    let row = home.inventory.find((b) => b.build_id === id)
    if (!row) {
        row = { build_id: id, total_num: 0, used_num: 0, unlock: true }
        home.inventory.push(row)
    }
    ensure(row.total_num + count <= 0xffffffff, 'Building quantity overflow')
    row.total_num += count
    if (count > 0) row.unlock = true
    if (count > 0 && buildableOutdoors(config)) refreshAutoBuildShortcut(home, id)
    state.homeRevision = (state.homeRevision || 0) + 1
}
