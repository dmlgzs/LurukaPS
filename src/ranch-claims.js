import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { grantRewards } from './rewards.js'
import { drainRanchPending, ranchCatalog, writableRanch } from './ranch.js'
import { ranchItem, ranchStoreItems, ranchItemSlots } from './ranch-items.js'

export function ranchStoredSlots(stores, tables) {
    return ranchStoreItems(tables, stores).reduce((count, item) => count + ranchItemSlots(item), 0)
}
// HomeStoreModule_Satiety.IsWorkPause checks both the canteen and workPause.
// A zero wire balance by itself can still represent a positive fraction.
const harvestPaused = (pet) => pet.work_pause || pet.canteen_id > 0
// Both a single 6161 and an offline batch must stop at the first drop that
// does not fit. Only the affected stack can change the number of used cells.
function transferToStorage(tables, state, ranch, pet, drops) {
    ensure(
        pet?.work_status === 6 &&
            pet.work_build === ranch.block_id &&
            pet.capacity_id === ranchCatalog(tables).constants.get('HOME_PET_RANCH_HARVEST_ATTRIBUTE'),
        'Ranch has no active harvesting worker',
        ErrorCode.BuildPetAutoWorkInvalid,
    )
    ensure(
        !harvestPaused(pet),
        'Ranch harvesting worker is paused',
        pet.work_pause && pet.satiety_val === 0 ? ErrorCode.BuildPetSatietyIsNotEnough : ErrorCode.NeedPet,
    )
    const limit = ranchCatalog(tables).levels.get(ranch.lv)?.storageLimit
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Invalid ranch storage capacity', ErrorCode.GameConfig)
    const stores = ranchStoreItems(tables, ranch.stores)
    const byItem = new Map(stores.map((row) => [row.itemtype + ':' + row.itemid, row]))
    let used = stores.reduce((sum, row) => sum + ranchItemSlots(row), 0)
    const moved = new Set()
    for (const drop of drops) {
        ensure(
            Number.isSafeInteger(drop.guid) && drop.guid > 0 && drop.guid <= 0xffffffff && !moved.has(drop.guid),
            'Invalid ranch pickup identity',
            ErrorCode.GameConfig,
        )
        const next = ranchItem(tables, drop.item)
        const key = next.itemtype + ':' + next.itemid,
            old = byItem.get(key)
        if (old) {
            next.itemnum += old.itemnum
            ensure(next.itemnum <= 0xffffffff, 'Ranch stored amount overflow', ErrorCode.GameConfig)
        }
        const cells = used + ranchItemSlots(next) - (old ? ranchItemSlots(old) : 0)
        if (cells > limit) break
        if (old) old.itemnum = next.itemnum
        else {
            stores.push(next)
            byItem.set(key, next)
        }
        used = cells
        moved.add(drop.guid)
    }
    if (!moved.size) return 0
    ranch.stores = stores
    ranch.drops = ranch.drops.filter((drop) => !moved.has(drop.guid))
    for (const guid of moved) rememberRanchClaim(ranch, 'reward', guid)
    state.homeRevision = (state.homeRevision || 0) + moved.size
    return moved.size
}
export function storeRanchDrop(tables, state, ranch, guid) {
    ensure(
        Number.isSafeInteger(guid) && guid > 0 && guid <= 0xffffffff,
        'Invalid ranch pickup identity',
        ErrorCode.InvalidArgument,
    )
    const drop = ranch.drops.find((drop) => drop.guid === guid)
    if (!drop && ranch.claimedRewardGuids?.includes(guid)) return false
    ensure(drop, 'Ranch drop is no longer present', ErrorCode.HomeRanchDropNotExist)
    const pet = findActor(petView(state), ranch.harvest_pet)
    ensure(transferToStorage(tables, state, ranch, pet, [drop]) === 1, 'Ranch storage is full', ErrorCode.BagItemFull)
    return true
}

function activeHarvester(state, ranch) {
    if (!ranch.drops.length || ranch.harvest_pet === '0') return
    const pet = findActor(petView(state), ranch.harvest_pet)
    if (pet?.work_status === 6 && pet.work_build === ranch.block_id && !harvestPaused(pet)) return pet
}

// The producer already owns this writable ranch. A second copy would strand
// subsequent drops and bonus counters in the old draft.
export function harvestDueFloor(tables, state, ranch, labor, at) {
    const record = labor[ranch.harvest_pet]
    if (!record || record.paused || record.from >= at) return false
    const pet = activeHarvester(state, ranch)
    if (!pet || record.key !== `6:r${ranch.block_id}:${pet.capacity_id}`) return false
    return transferToStorage(tables, state, ranch, pet, ranch.drops) > 0
}

// Pickup by the assigned harvester while the client is away. In the home scene
// the pet's own behaviour tree sends RanchPetAutoGetReward for each drop.
export function storeRanchDropsInBackground(tables, state, now) {
    let stored = false
    for (const ranch of Object.values(state.home?.ranches ?? {})) {
        const pet = activeHarvester(state, ranch)
        if (!pet) continue
        for (;;) {
            const draft = writableRanch(state, ranch.block_id)
            if (!transferToStorage(tables, state, draft, pet, draft.drops)) break
            stored = true
            const full = draft.drops.length > 0
            if (!drainRanchPending(tables, state, draft, now).changed || full) break
        }
    }
    return stored
}

export function rememberRanchClaim(ranch, kind, guid) {
    const key = kind === 'egg' ? 'claimedEggGuids' : 'claimedRewardGuids'
    const ids = (ranch[key] ??= [])
    if (!ids.includes(guid)) ids.push(guid)
    // Local retry window only. IDs are monotonic and never reused, so an older
    // request outside the window fails as missing instead of paying twice.
    if (ids.length > 256) ids.splice(0, ids.length - 256)
}
function select(ranch, ids, kind) {
    ensure(
        Array.isArray(ids) &&
            ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff) &&
            new Set(ids).size === ids.length,
        'Invalid ranch pickup identities',
        ErrorCode.InvalidArgument,
    )
    const eggs = kind === 'egg',
        list = eggs ? ranch.eggs : ranch.drops,
        seen = eggs ? ranch.claimedEggGuids : ranch.claimedRewardGuids
    return ids.flatMap((id) => {
        const entry = list.find((entry) => entry.guid === id)
        ensure(
            entry || seen?.includes(id),
            'Ranch pickup is no longer present',
            eggs ? ErrorCode.HomeRanchNotExistThisPetEgg : ErrorCode.HomeRanchDropNotExist,
        )
        return entry ? [entry] : []
    })
}
function transferEggs(tables, state, eggs) {
    if (!eggs.length) return
    const limit = Number(tables.get('game').find((row) => row.title === 'PET_EGG_LIMITS')?.value)
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Invalid egg inventory capacity', ErrorCode.GameConfig)
    state.petEggs ??= []
    ensure(state.petEggs.length + eggs.length <= limit, 'Pet egg inventory is full', ErrorCode.EggBagNumIsMax)
    for (const egg of eggs) {
        ensure(tables.find('pet_egg', egg.configid), 'Missing ranch egg configuration', ErrorCode.EggConfNotExist)
        ensure(
            egg.hatch_state === 0 &&
                Array.isArray(egg.egg_affix) &&
                egg.egg_affix.every((id) => tables.find('egg_affix', id)),
            'Invalid saved ranch egg',
            ErrorCode.GameConfig,
        )
        ensure(
            !state.petEggs.some((other) => other.guid === egg.guid),
            'Ranch egg identity conflicts with inventory',
            ErrorCode.GameConfig,
        )
        state.petEggs.push({ ...egg, egg_affix: [...egg.egg_affix] })
        state.nextEggGuid = Math.max(state.nextEggGuid || 1, egg.guid + 1)
    }
    state.eggRevision = (state.eggRevision || 0) + 1
}
export function pickRanchDrops(tables, state, ranch, request) {
    const ids = request.reward_guids ?? [],
        eggIds = request.egg_guids ?? []
    ensure(ids.length || eggIds.length, 'No ranch pickups selected', ErrorCode.InvalidArgument)
    const drops = select(ranch, ids, 'reward'),
        eggs = select(ranch, eggIds, 'egg')
    // Both selections are validated before inventory mutation. Persisted egg
    // identity and affixes move intact; generating another egg would reroll it.
    const rewards = grantRewards(
        tables,
        state,
        drops.map((drop) => drop.item),
    )
    transferEggs(tables, state, eggs)
    for (const drop of drops) rememberRanchClaim(ranch, 'reward', drop.guid)
    for (const egg of eggs) rememberRanchClaim(ranch, 'egg', egg.guid)
    ranch.drops = ranch.drops.filter((drop) => !ids.includes(drop.guid))
    ranch.eggs = ranch.eggs.filter((egg) => !eggIds.includes(egg.guid))
    if (drops.length || eggs.length) state.homeRevision = (state.homeRevision || 0) + 1
    return rewards
}
