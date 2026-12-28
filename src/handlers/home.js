import { upsertHomeWishlist, deleteHomeWishlist, traceHomeWishlist } from '../home-wishlist.js'
import { ErrorCode } from '../error-codes.js'
import { requirePetModel } from '../pet-model-eligibility.js'
import { productionTables } from '../production-tables.js'
import { ensure, textValue, pet } from './common.js'
import { ensurePetName } from '../pets.js'
import { caressPet } from '../pet-caress.js'
import { ensureHome, homePayload } from '../home.js'
import { changeHomeHubPosition, homeHubStationPets } from '../home-hub.js'
import { homeTreePayload, homeTreeState, upgradeHomeTree } from '../home-tree.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { mountPayload, repairMountSelection } from '../mounts.js'
import { syncBattle } from '../battle.js'
import { clearFarmPetSlots } from './farm-workers.js'
import { clearProductionPetSlots } from './production-workers.js'
import { detachWorkerMount, rememberMap, worldSync, WORLD_MAP_CMD_ENTER } from './world.js'
import { dormTopics } from '../home-dorm.js'
import { registerRanch } from './ranch.js'
import { clearRanchPetSlots, ranchWorkerLimit } from '../ranch.js'
import { registerHomeExchange } from './home-exchange.js'
import { mergeHomeBuildingShortcutWriteback } from '../home-building-presentation.js'
import { registerHomePetShow } from '../home-pet-show.js'
import { detachDisplayedPet } from '../home-pet-show-state.js'
import { registerHomeTotem } from './home-totem.js'

function homeScenePosition(tables) {
    const homeMapId = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
    ensure(Number.isInteger(homeMapId) && homeMapId > 0, 'Missing home map id', ErrorCode.GameConfig)

    const point = tables.get('world_borthpos').find((row) => row.cityId === homeMapId && Number(row.mainPoint) === 1)
    const area = tables.get('world_area').find((row) => row.sceneId === homeMapId)
    ensure(point && area, 'Missing home scene spawn configuration', ErrorCode.NotFoundBirthPoint)

    return { ...tables.position(point), area_id: area.id }
}

export function registerHome(on, tables) {
    tables = productionTables(tables)
    registerRanch(on, tables)
    registerHomeExchange(on, tables)
    registerHomePetShow(on, tables)
    registerHomeTotem(on, tables)
    on('ChangeHomeHubPos', (c, request) => {
        const hub = homePayload(tables, c.state).home_hub
        changeHomeHubPosition(c.state, request, hub)
        return {}
    })
    const change = (c) => {
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
    }
    on('HomeTreeUpgrade', (c) => {
        const map = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        ensure(Number.isSafeInteger(map) && map > 0, 'Missing home map configuration', ErrorCode.GameConfig)
        ensure(c.state.world.map_id === map, 'Landscape tree requires the home scene', ErrorCode.PlayerNotInHome)
        ensureHome(tables, c.state)
        if (!upgradeHomeTree(tables, c.state))
            c.pushBefore('CSProtoHomeSync', { tree: homeTreePayload(tables, c.state) })
        return {}
    })
    on('HomeTreeStageDone', (c) => {
        ensureHome(tables, c.state)
        const tree = homeTreeState(tables, c.state)
        // Presentation acknowledgements may arrive after a scene transition.
        // They neither award resources nor advance the landscape tree stage.
        if (tree.is_new) {
            tree.is_new = false
            change(c)
        } else c.pushBefore('CSProtoHomeSync', { tree: homeTreePayload(tables, c.state) })
        return {}
    })
    on('PetCaress', (c, r) => {
        const homeMapId = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        ensure(c.state.world.map_id === homeMapId, 'Pet caress requires the home scene')
        const target = pet(c.state, r.u64),
            named = ensurePetName(tables, target),
            result = caressPet(tables, c.state, target, c.now)
        if (named || result.changed) {
            c.state.petRevision = (c.state.petRevision || 0) + 1
            c.petGrowth = {
                guid: target.guid,
                favorChanged: result.response.favor_lv_add > 0,
                attributesChanged: false,
            }
        }
        return result.response
    })
    on('PetStationInHomeHub', (c, r) => {
        const p = pet(c.state, r.pet_guid),
            home = ensureHome(tables, c.state),
            station = homeHubStationPets(c.state)
        ensure(r.type === 0 || r.type === 1, 'Invalid home-hub pet action')
        if (r.type === 0) {
            requirePetModel(tables, p)
            if (station.includes(p.guid)) return {}
            const unlocked = ranchWorkerLimit(tables, c.state, 'worker_max')
            ensure(station.length < unlocked, 'Home-hub pet slots are full', ErrorCode.HomeHubFull)
            ensure(!p.work_status || [6, 7].includes(p.work_status), 'Pet is working elsewhere')
            detachDisplayedPet(c, p.guid)
            if (p.work_status === 6) clearRanchPetSlots(c.state, p.guid)
            const bound = c.state.player.heros_info.heros.filter((hero) => hero.pet_id === p.guid)
            for (const hero of bound) hero.pet_id = '0'
            if (bound.length || (p.hero_id && p.hero_id !== '0')) {
                p.hero_id = '0'
                reconcileFormationPets(c.state)
                c.push('CSProtoSyncPlayerData', {
                    heros_info: c.state.player.heros_info,
                    group_mgrs: c.state.player.group_mgrs,
                })
            }
            detachWorkerMount(c, p)
            p.work_status = 7
            p.work_build = 0
            p.capacity_id = 0
            station.push(p.guid)
        } else {
            const index = station.indexOf(p.guid)
            const harvest = p.work_status === 6 && home.ranches?.[p.work_build]?.harvest_pet === p.guid
            if (index < 0 && p.work_status !== 7 && !harvest) return {}
            if (p.work_status === 5) clearFarmPetSlots(c.state, p.guid)
            if (p.work_status === 6) clearRanchPetSlots(c.state, p.guid)
            if ([1, 2].includes(p.work_status)) clearProductionPetSlots(c.state, p.guid, c.now)
            if (index >= 0) station.splice(index, 1)
            if ([1, 2, 5, 6, 7].includes(p.work_status)) {
                p.work_status = 0
                p.work_build = 0
                p.capacity_id = 0
            }
        }
        p.station_lock = false
        home.stationPets = station
        c.state.petRevision = (c.state.petRevision || 0) + 1
        if (repairMountSelection(tables, c.state)) c.pushBefore('CSProtoRideMountInfo', mountPayload(tables, c.state))
        change(c)
        return {}
    })
    on('EnterHome', (c, r) => {
        ensure(
            !r.creator_id || r.creator_id === c.id,
            'Visiting other homes is not implemented',
            ErrorCode.InvalidProtoID,
        )
        ensureHome(tables, c.state)
        const position = homeScenePosition(tables)
        rememberMap(c, position.map_id)
        Object.assign(c.state.world, position)
        delete c.state.combat
        change(c)
        const sceneContext = { ...c, push: c.pushBefore }
        c.pushBefore('SCProtoHomeHeroStoryInfoNtf', dormTopics(tables, c.state, c.now))
        // The client starts SceneService.EnterScene from WorldMapSync cmd 256.
        worldSync(sceneContext, r, WORLD_MAP_CMD_ENTER)
        syncBattle(sceneContext)
        return {}
    })
    on('SetHomeName', (c, r) => {
        ensureHome(tables, c.state).name = textValue(r.name, 30)
        change(c)
        return {}
    })
    on('HomeShortcutChange', (c, r) => {
        ensure(r.shortcut_bar.length > 0 && r.shortcut_bar.length <= 2, 'Invalid shortcut groups')
        const home = ensureHome(tables, c.state),
            types = new Set()
        for (let bar of r.shortcut_bar) {
            ensure([1, 2].includes(bar.type) && !types.has(bar.type), 'Invalid shortcut type')
            types.add(bar.type)
            ensure(bar.item_id.length <= 64, 'Too many shortcut slots')
            for (const id of bar.item_id) {
                ensure(Number.isInteger(id) && id >= -1, 'Invalid shortcut item')
                if (id > 0)
                    ensure(tables.find(bar.type === 1 ? 'home_building' : 'common_item', id), 'Unknown shortcut item')
            }
            bar = mergeHomeBuildingShortcutWriteback(tables, c.state, bar)
            const index = home.shortcuts.findIndex((x) => x.type === bar.type)
            if (bar.type === 1) {
                const oldIds = new Set((home.shortcuts[index]?.item_id ?? []).filter((id) => id > 0))
                const newIds = new Set(bar.item_id.filter((id) => id > 0))
                const suppressed = new Set(home.suppressedBuildShortcuts ?? [])
                for (const id of oldIds) if (!newIds.has(id)) suppressed.add(id)
                for (const id of newIds) suppressed.delete(id)
                home.suppressedBuildShortcuts = [...suppressed]
                home.autoBuildShortcutIds = (home.autoBuildShortcutIds ?? []).filter((id) => !oldIds.has(id))
            } else {
                const oldIds = new Set((home.shortcuts[index]?.item_id ?? []).filter((id) => id > 0))
                const newIds = new Set(bar.item_id.filter((id) => id > 0))
                const suppressed = new Set(home.suppressedCropShortcuts ?? [])
                for (const id of oldIds) if (!newIds.has(id)) suppressed.add(id)
                for (const id of newIds) suppressed.delete(id)
                home.suppressedCropShortcuts = [...suppressed]
                home.autoCropShortcutIds = (home.autoCropShortcutIds ?? []).filter((id) => newIds.has(id))
            }
            if (index < 0) home.shortcuts.push(bar)
            else home.shortcuts[index] = bar
        }
        change(c)
        return {}
    })
    on('AddHomeMaterialWishList', (c, r) => {
        ensureHome(tables, c.state)
        upsertHomeWishlist(tables, c.state, r)
        change(c)
        return {}
    })
    on('DelHomeMaterialWishList', (c, r) => {
        ensureHome(tables, c.state)
        deleteHomeWishlist(tables, c.state, r.u32)
        change(c)
        return {}
    })
    for (const [name, value] of [
        ['TraceHomeMaterialWishList', true],
        ['UnTraceHomeMaterialWishList', false],
    ])
        on(name, (c, r) => {
            ensureHome(tables, c.state)
            traceHomeWishlist(tables, c.state, r.u32, value)
            change(c)
            return {}
        })
}
