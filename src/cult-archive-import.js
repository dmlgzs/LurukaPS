import { GameError, ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { permanentModel } from './growup-permanent.js'
import { permanentRunGuid } from './growup-initial-perks.js'
import { growupEndingTrial } from './growup-ending.js'
import { archiveSlotLimit, requireArchiveRating, skillSnapshot } from './cult-archive-data.js'
import { validInstanceUint64 } from './solo-dungeon-history.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (condition, message) => ensure(condition, message, ErrorCode.GameConfig)

function verifySlot(system, id, slot, at) {
    const { config, attrs, aids } = permanentModel(system, id)
    valid(
        uint(slot.archive_id) && slot.archive_id >= 1 && slot.archive_id <= archiveSlotLimit(config),
        '槽位不在当前活动范围内',
    )
    valid(
        validInstanceUint64(slot.guid) &&
            slot.guid !== '0' &&
            validInstanceUint64(slot.archive_time) &&
            Number(slot.archive_time) > 0 &&
            Number(slot.archive_time) <= at,
        '存档编号或时间无效',
    )
    valid(validInstanceUint64(slot.final_score) && Number(slot.final_score) <= 0x7fffffff, '存档评分无效')
    requireArchiveRating(system, id, slot.final_score)
    const ending = system.tables
        .get('game_events_cul_end')
        .find((r) => r.systemId === id && r.endingId === slot.ending_id)
    valid(
        ending &&
            system.tables
                .get('game_events_cul_starting')
                .some(
                    (r) =>
                        r.systemId === id &&
                        r.startingId === slot.starting_id &&
                        growupEndingTrial(system.tables, ending, r.difficult),
                ),
        '开局或结局与活动不符',
    )
    const values = slot.growup_train_attr
    valid(
        Array.isArray(values) &&
            values.length === attrs.size &&
            new Set(values.map((x) => x.attr_id)).size === attrs.size &&
            values.every(
                (x) =>
                    attrs.has(x.attr_id) &&
                    uint(x.attr_value) &&
                    x.attr_value <= config.maxAttr &&
                    uint(x.cur_node ?? 0),
            ),
        '培养属性无效',
    )
    const chars = slot.assist_chars
    valid(
        Array.isArray(chars) &&
            chars.length > 0 &&
            new Set(chars.map((x) => x.assist_char_id)).size === chars.length &&
            chars.every(
                (x) =>
                    aids.has(x.assist_char_id) &&
                    uint(x.bond) &&
                    (x.is_bond_train === undefined || typeof x.is_bond_train === 'boolean'),
            ),
        '助战伙伴与活动不符',
    )
    valid(slot.skill_tree_data, '缺少技能树')
    return skillSnapshot(system.tables, id, {
        skill_tree_data: {
            chains: slot.skill_tree_data.chains ?? [],
            unlocked_nodes: slot.skill_tree_data.unlocked_nodes ?? [],
        },
    })
}

// A slot is evidence of a saved build, never of a local victory or payment.
export function importCultSlots(system, row, entry, history, slots, owner, at, skipped) {
    const seenIds = new Set(),
        seenGuids = new Set(),
        duplicates = new Set()
    for (const slot of slots) {
        if (seenIds.has(slot.archive_id)) duplicates.add(slot.archive_id)
        if (seenGuids.has(slot.guid)) duplicates.add(slot.guid)
        seenIds.add(slot.archive_id)
        seenGuids.add(slot.guid)
    }
    const remap = new Map()
    for (const slot of slots) {
        try {
            valid(!duplicates.has(slot.archive_id) && !duplicates.has(slot.guid), '槽号或编号重复')
            const skills = verifySlot(system, row.systemId, slot, at)
            // Reserve the sequence before copyPlayerState rewrites the owner.
            const guid = permanentRunGuid(entry, owner)
            remap.set(slot.guid, guid)
            history.archive.push({ ...structuredClone(slot), skill_tree_data: skills, guid })
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            skipped.push(`养成活动 ${row.id} 无尽槽位 ${slot.archive_id}（${error.message}）`)
        }
    }
    // Preserve unrelated examination IDs. No live run is restored by import.
    for (const result of history.trails) if (remap.has(result.guid)) result.guid = remap.get(result.guid)
}
