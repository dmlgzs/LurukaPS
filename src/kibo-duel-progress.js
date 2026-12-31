import { editPet, petView } from './roster-draft.js'
import { actorSlotsFor } from './roster-index.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { maximumLevel, advanceLevel, applyPetExperience } from './handlers/progression.js'
import { creditDuelAreaExperience, reconcileDuelAreaLevels } from './kibo-duel-area-levels.js'

// KiBoDuelStore.GetPreLevel follows the order inside levelGroup. A higher
// difficulty need not have an adjacent ID or share the group ID.
const prerequisites = new WeakMap()
function duelPrerequisites(tables) {
    let previous = prerequisites.get(tables)
    if (previous) return previous
    previous = new Map()
    for (const group of tables.get('kibo_duel_npc_level_group')) {
        const levels = String(group.levelGroup).split('|').map(Number)
        if (levels.length < 2) continue
        ensure(
            new Set(levels).size === levels.length &&
                levels.every((id) => Number.isSafeInteger(id) && id > 0 && tables.find('kibo_duel', id)),
            'Invalid duel level sequence',
            ErrorCode.GameConfig,
        )
        for (let i = 1; i < levels.length; i++) {
            ensure(!previous.has(levels[i]), 'Ambiguous duel prerequisite', ErrorCode.GameConfig)
            previous.set(levels[i], levels[i - 1])
        }
    }
    prerequisites.set(tables, previous)
    return previous
}

function cleared(records, id) {
    const row = records?.[id]
    return row?.id === id && Number(row.success_time) > 0
}

// The client replaces its lock set on 10740, including partial refreshes.
// It tests the local area level separately from these prerequisite locks.
export function lockedNpcDuels(tables, state) {
    const records = readDraftField(state, 'kiboDuelRecords')
    const locked = []
    for (const [id, previous] of duelPrerequisites(tables)) if (!cleared(records, previous)) locked.push(id)
    return locked
}

export function requireNpcDuelUnlocked(tables, state, duel) {
    if (duel.areaLevel > 0)
        ensure(
            duelAreaLevel(tables, state, duel.areaType) >= duel.areaLevel,
            'Duel area level is too low',
            ErrorCode.KiboDuelAreaLvl,
        )
    const previous = duelPrerequisites(tables).get(duel.id)
    if (previous)
        ensure(
            cleared(readDraftField(state, 'kiboDuelRecords'), previous),
            'Previous duel is not cleared',
            ErrorCode.KiboPreDuelNotSuccess,
        )
}

// The authority is the stored level produced by grantDuelAreaExperience and
// sent in10740; leftover XP and victory/participation counts are not levels.
export function duelAreaLevel(tables, state, areaId) {
    ensure(
        tables.get('kibo_duel_area_type').some((row) => row.Id === areaId),
        'Duel area definition is unavailable',
        ErrorCode.KiboDuelAreaNotExist,
    )
    const areas = readDraftField(state, 'kiboDuelAreas')
    ensure(
        areas === undefined || (areas && typeof areas === 'object' && !Array.isArray(areas)),
        'Invalid authoritative duel area ledger',
        ErrorCode.GameConfig,
    )
    const saved = areas?.[areaId],
        level = saved === undefined ? 1 : saved?.lvl
    ensure(
        (saved === undefined || (saved && typeof saved === 'object' && !Array.isArray(saved) && saved.id === areaId)) &&
            Number.isSafeInteger(level) &&
            level >= 1 &&
            level <= 0xffffffff &&
            tables.get('kibo_duel_area_level').some((row) => row.areaType === areaId && row.level === level),
        'Invalid authoritative duel area level',
        ErrorCode.GameConfig,
    )
    return level
}

export function grantDuelAreaExperience(tables, state, currencyId, amount) {
    return creditDuelAreaExperience(tables, state, currencyId, amount)
}

export function grantDuelPetExperience(tables, state, guids, amount, profiles) {
    const rows = tables.get('pet_level'),
        cap = maximumLevel(rows, state.player.basic_info.lv),
        infos = [],
        roster = petView(state),
        targets = new Set(guids.map(String)),
        slots = new Map()
    for (const i of actorSlotsFor(roster, targets)) {
        const guid = roster[i].guid
        if (!slots.has(guid)) slots.set(guid, i)
    }
    for (const guid of targets) {
        const slot = slots.get(guid)
        if (slot === undefined) continue // Trial pets are not permanent inventory pets.
        const pet = editPet(state, guid, slot)
        profiles?.set(guid, pet)
        const before = { pet_guid: pet.guid, old_lv: pet.lv, old_exp: pet.exp ?? 0 }
        if (pet.lv < cap) {
            const result = advanceLevel(rows, pet.lv, pet.exp ?? 0, amount, cap)
            applyPetExperience(tables, pet, result)
        } else {
            pet.exp = (pet.exp ?? 0) + amount
            ensure(Number.isSafeInteger(pet.exp) && pet.exp <= 0xffffffff, 'Pet experience overflow')
        }
        infos.push({ ...before, now_lv: pet.lv, now_exp: pet.exp })
    }
    if (infos.length) state.petRevision = (state.petRevision ?? 0) + 1
    return infos
}

// 11806 reports this attempt. 10740 keeps the fastest winning time, with
// zero reserved by GetIsSuccess for an uncleared duel.
export function recordDuelWin(state, duel, elapsed, mask) {
    const records = (state.kiboDuelRecords ??= {})
    const old = records[duel.id]
    const seconds = Math.max(1, Math.floor(elapsed))
    const previous = Number(old?.success_time ?? 0)
    let success_time = old?.success_time
    if (previous > duel.time) {
        // Older saves recorded a Unix timestamp. Keep that completion proof
        // intact and start measuring only actual subsequent wins.
        const times = (state.kiboDuelLegacyBestSeconds ??= {})
        if (!times[duel.id] || seconds < times[duel.id]) times[duel.id] = seconds
    } else if (!previous || seconds < previous) success_time = String(seconds)
    const star = (old?.star ?? 0) | mask
    if (success_time !== old?.success_time || star !== old?.star) records[duel.id] = { id: duel.id, star, success_time }
}

export function duelRecordSnapshot(state, id) {
    const records = readDraftField(state, 'kiboDuelRecords') ?? {}
    const rows = id === undefined ? Object.values(records) : [records[id]]
    const times = readDraftField(state, 'kiboDuelLegacyBestSeconds')
    if (!times) return rows
    return rows.map((row) => {
        const best = times[row.id]
        return Number.isSafeInteger(best) && best > 0 && best < Number(row.success_time)
            ? { ...row, success_time: String(best) }
            : row
    })
}

export function duelProgressSnapshot(tables, state) {
    const area_infos = tables
        .get('kibo_duel_area_type')
        .map((area) => state.kiboDuelAreas?.[area.Id] ?? { id: area.Id, lvl: 1, exp: 0, got_lvl_reward: [1] })
    const unlocked = new Set()
    for (const info of area_infos)
        for (const row of tables
            .get('kibo_duel_area_level')
            .filter((row) => row.areaType === info.id && row.level <= info.lvl))
            for (const id of String(row.kiboDuelSkill || '')
                .split('|')
                .filter(Boolean)) {
                const skill = tables.find('kibo_duel_skill', Number(id))
                if (skill?.skillId) unlocked.add(skill.skillId)
            }
    return { area_infos, unlock_skills: [...unlocked], locked_kibo_duel: lockedNpcDuels(tables, state) }
}

export function reconcileDuelAreaProgress(c) {
    const changed = reconcileDuelAreaLevels(c.tables, c.state)
    if (!changed.length) return false
    c.pushBefore('CSProtoSyncPlayerData', {
        attr_infos: { attrs: changed.map((area) => ({ attr_id: area.currencyId, attr_val: String(area.exp) })) },
    })
    c.pushBefore('CSProtoKiboDuelGroupInfoSync', {
        use_slot: c.state.kiboDuelSlot ?? 1,
        ...duelProgressSnapshot(c.tables, c.state),
    })
    return true
}
