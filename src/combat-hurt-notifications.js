import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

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
