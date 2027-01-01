import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Preserve receipt identity when the same ordered conditions change only
// their separator. Empty expressions retain the gate on the same row.
export function journeyUnlockText(row) {
    const text = row.unlockConditionS
    if (!text) return row.unlockCondition
    ensure(
        typeof text === 'string' && /^\d+(?:#\d+)*(?:&&\d+(?:#\d+)*)*$/.test(text),
        'Unsupported journey unlock expression',
        ErrorCode.JourneyConfError,
    )
    return text.replaceAll('&&', '|')
}
