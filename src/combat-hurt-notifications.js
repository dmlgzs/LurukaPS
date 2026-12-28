import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// 10705 also contains element and attribute events. A 10706 packet
// needs only its own accepted hit references, in client lookup order.
// The input indices have already been validated by expandBattleReport.
// Rewrite only fresh ACK objects. Nested verification still aliases the request.
export function hurtDictionary(dictionary, notifications) {
    if (!dictionary?.length) return []
    const ids = [],
        slots = new Map()
    const remap = (index) => {
        if (!index || index === '0') return index
        const value = dictionary[Number(index) - 1]
        let slot = slots.get(value)
        if (slot === undefined) {
            slot = ids.push(value)
            slots.set(value, slot)
        }
        return typeof index === 'number' ? slot : String(slot)
    }
    for (const { hurt_info: h } of notifications) {
        if (h.from_id !== undefined) h.from_id = remap(h.from_id)
        if (h.tar_id !== undefined) h.tar_id = remap(h.tar_id)
        if (h.skill_id !== undefined) h.skill_id = remap(h.skill_id)
        if (h.element_uniqueId !== undefined) h.element_uniqueId = remap(h.element_uniqueId)
        if (h.verify_info?.related_index !== undefined) {
            h.verify_info = { ...h.verify_info, related_index: remap(h.verify_info.related_index) }
        }
    }
    return ids
}

// DamageService.ParseInfo reports SP in hundredths. The10706 receive path
// passes from_sp/tar_sp directly to EntitySyncBlock/AliveProperty.SetSp.
// Reflect only accepted whole-point SP, never the report's scaled snapshot.
export function acceptedHurtNotification(original, expanded, hp, currentSp) {
    const result = { ...original, cur_hp: hp }
    const put = (field, id) => {
        const value = currentSp(id)
        if (value === undefined) {
            // No authoritative SP model for this actor: omit the optional
            // update instead of inventing0 or echoing unaccepted input.
            delete result[field]
            return
        }
        ensure(
            Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff,
            'Accepted battle SP is outside notification range',
            ErrorCode.GameConfig,
        )
        result[field] = value
    }
    if (original.from_sp !== undefined) put('from_sp', expanded.from_id)
    if (original.tar_sp !== undefined || original.delta_sp !== undefined) {
        put('tar_sp', expanded.tar_id)
        // reportSp has already applied an accepted explicit delta. A final
        // absolute value must not be followed by a second delta on the client.
        delete result.delta_sp
    }
    return result
}
