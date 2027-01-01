import { parsePetGuid, petGuidAllocationFloor } from './pet-guid.js'
import { ownedWirePet, restoreWirePet } from './pet-wire-profile.js'
import { freePetSlots, lockedPetBoxes, petBoxCount } from './pet-box-locks.js'
import { hatchCardSyncFields } from './hatch-cards.js'
import { GameError } from './handlers/common.js'
import { releaseLedger } from './release-ledger.js'
import { CaptureError } from './capture-file.js'

const idlePet = {
    work_status: 0,
    work_build: 0,
    work_start_time: 0,
    work_pause: false,
    work_hungry: false,
    canteen_id: 0,
    show_build_guid: 0,
    station_time: 0,
    tour_state: 0,
}

// petAction.rsp_syncPet and rsp_syncPetEggItem populate by GUID before
// applying the same packet's removals. Deleting an instance does not erase
// the species record or allow the allocator to reuse a captured identity.
export function restoreCapturedPets(tables, state, syncs, uid, known) {
    const pets = new Map(),
        vitals = new Map()
    const recorded = new Set()
    let nextIndex = 1
    for (const data of syncs) {
        // 6572 moves existing pets only. Apply all destinations before checking
        // occupancy so an exchange does not collide with its own source slots.
        for (const { guid, box_id } of data.positions ?? []) {
            const pet = pets.get(guid)
            if (pet && box_id) pets.set(guid, { ...pet, box_id })
        }
        for (const pet of data.pet_infos?.pets ?? []) {
            if (!ownedWirePet(pet, uid)) continue
            pets.set(pet.guid, pet)
            nextIndex = Math.max(nextIndex, parsePetGuid(pet.guid).index + 1)
        }
        for (const info of data.pet_infos?.fight_info ?? []) {
            if (pets.has(info.uid)) vitals.set(info.uid, info)
        }
        for (const guid of data.pet_infos?.guid ?? []) {
            pets.delete(guid)
            vitals.delete(guid)
            const id = parsePetGuid(guid)
            if (id.type === 2 && id.ownerId === uid) nextIndex = Math.max(nextIndex, id.index + 1)
        }
        for (const id of data.record_pets ?? []) recorded.add(id)
    }
    state.recordPets = [...recorded]
    state.pets = known('奇波', 'pet', [...pets.values()], 'config_id').map((pet) => {
        const saved = { ...pet, ...idlePet }
        restoreWirePet(tables, saved)
        return saved
    })
    delete state.petProvenance
    delete state.petGuidAllocation
    state.petGuidAllocation = {
        version: 1,
        ownerId: uid,
        nextIndex: Math.max(nextIndex, petGuidAllocationFloor(tables, state)),
    }
    return vitals
}

// Keep only the final owned roster. UID remapping also rewrites these
// keys. The first login may still replace the initial story scene.
export function restoreCapturedPetVitals(state, vitals, skipped) {
    if (!vitals.size) return
    const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
    let missing = 0
    for (const pet of state.pets) {
        const row = vitals.get(pet.guid)
        if (!row) continue
        // FObjInfo has no defeat timer, and an absent scalar also decodes
        // as zero. Do not infer a revival, cooldowns or live effects.
        if (!uint(row.hp) || row.hp === 0 || !uint(row.sp ?? 0)) {
            missing++
            continue
        }
        ;(state.capturedPetVitals ??= {})[pet.guid] = {
            config_id: pet.config_id,
            hero_id: pet.hero_id,
            hp: row.hp,
            sp: row.sp ?? 0,
        }
    }
    if (missing) skipped.push(`${missing} 只奇波的战斗状态（生命、能量无效或缺少倒地恢复依据）`)
}

export function restoreCapturedBoxes(tables, state, syncs, boxes, skipped) {
    const count = petBoxCount(tables)
    const named = new Map(),
        occupied = new Set(),
        overflow = []
    const size = Number(tables.get('game').find((row) => row.title === 'PET_BOX_LIMIT')?.value)
    if (!Number.isInteger(size) || size <= 0 || size >= 100) throw new CaptureError('当前表格的奇波小屋容量无效')
    for (const row of boxes) if (Number.isInteger(row.id) && row.id >= 1 && row.id <= count) named.set(row.id, row)
    for (const pet of state.pets) {
        const pos = pet.box_id ?? 0
        if (pos === 0) continue
        const id = Math.floor(pos / 100)
        if (!Number.isSafeInteger(pos) || id < 1 || pos % 100 < 1 || pos % 100 > size || occupied.has(pos))
            throw new CaptureError('奇波小屋位置无效或重复，请核对登录分包')
        occupied.add(pos)
        if (id > count) overflow.push(pet)
        else if (!named.has(id)) named.set(id, { id, box_name: '' })
    }
    const locks = syncs.findLast((data) => data.lock_box_id !== undefined)?.lock_box_id
    if (locks?.length) {
        const available = locks.filter((id) => id <= count)
        if (available.length !== locks.length) skipped.push('超出当前容量的小屋锁定设置')
        try {
            state.lockedPetBoxes = lockedPetBoxes(tables, { lockedPetBoxes: available })
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            if (overflow.length || new Set(available).size >= count)
                throw new CaptureError('当前可用小屋全部锁定或锁定记录无效，无法安全导入')
            skipped.push('奇波小屋锁定列表（与当前小屋数量不符）')
        }
    }
    // LOCAL: plan every move before editing a single destination. Original
    // physical order, not the current UI permutation, determines priority.
    if (overflow.length) {
        const slots = freePetSlots(count, size, occupied, new Set(state.lockedPetBoxes), overflow.length)
        if (slots.length < overflow.length)
            throw new CaptureError(
                `需安置 ${overflow.length} 只超出容量的奇波，前 ${count} 间未锁定小屋只有 ${slots.length} 个空位，未导入`,
            )
        overflow.sort((a, b) => a.box_id - b.box_id)
        for (const [i, pet] of overflow.entries()) {
            pet.box_id = slots[i]
            const id = Math.floor(slots[i] / 100)
            if (!named.has(id)) named.set(id, { id, box_name: '' })
        }
        skipped.push(`原小屋位置超出前 ${count} 间，已将 ${overflow.length} 只奇波按原顺序移入未锁定空位`)
    }
    // Dropping paid boxes can leave holes in the display permutation.
    if (boxes.some((row) => row.id > count || row.display_pos > count)) {
        const order = Array.from({ length: count }, (_, i) => i + 1).sort(
            (a, b) => (named.get(a)?.display_pos || a) - (named.get(b)?.display_pos || b),
        )
        for (const [i, id] of order.entries())
            if (named.has(id) || i + 1 !== id) named.set(id, { id, box_name: '', ...named.get(id), display_pos: i + 1 })
    }
    state.petBoxes = [...named.values()].sort((a, b) => a.id - b.id)
}

// The recorder also emits zero scalar defaults on profile-only changes.
// Only a timestamped count proves use of the current business day's quota.
export function restoreCapturedRelease(state, kind, syncs, now, hour) {
    const day = releaseLedger({}, kind, now, hour)
    for (const { free_reward_num: count, last_free_time: lastTime } of syncs) {
        if (
            !Number.isSafeInteger(count) ||
            count < 0 ||
            count > 0xffffffff ||
            !Number.isSafeInteger(lastTime) ||
            lastTime <= 0 ||
            lastTime > now ||
            releaseLedger({}, kind, lastTime, hour).period !== day.period
        )
            continue
        day.count = Math.max(day.count, count)
        day.lastTime = Math.max(day.lastTime, lastTime)
    }
    if (day.lastTime) (state.releaseLedgers ??= {})[kind] = day
}

export function capturedEggs(tables, syncs, known, skipped) {
    const eggs = new Map()
    let maximum = 0
    const reserve = (guid) => {
        if (!Number.isSafeInteger(guid) || guid <= 0 || guid > 0xffffffff)
            throw new CaptureError('抓包中奇波蛋编号无效')
        maximum = Math.max(maximum, guid)
    }
    for (const data of syncs) {
        for (const row of data.egg_infos?.eggs ?? []) {
            eggs.set(row.guid, row)
            reserve(row.guid)
        }
        for (const guid of data.egg_infos?.guid ?? []) {
            eggs.delete(guid)
            reserve(guid)
        }
    }
    const petEggs = known('奇波蛋', 'pet_egg', [...eggs.values()], 'configid').map((egg) => ({
        ...egg,
        hatch_state: 0,
        hatch_build_guid: 0,
    }))
    const fields = { petEggs, nextEggGuid: maximum + 1 }
    const id = syncs.at(-1)?.default_catch_card_id
    if (id) {
        try {
            hatchCardSyncFields(tables, { hatchDefaultCatchCardId: id })
            fields.hatchDefaultCatchCardId = id
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            skipped.push(`默认孵化卡 ${id}（当前表中不可用）`)
        }
    }
    return fields
}
