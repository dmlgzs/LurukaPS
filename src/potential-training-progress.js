import { createHash } from 'node:crypto'
import { parsePetGuid } from './pet-guid.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    digest = (value) => createHash('sha256').update(value).digest('hex'),
    warned = new Set()

function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[potential-training-progress] ' + JSON.stringify({ reason, action: 'preserve-unproven-history' }))
    } catch {
        // Optional progress metadata does not block ordinary player actions.
    }
}

export function potentialTrainingProgressRule(tables, tokens) {
    const condition = tables.find('common_condition', 16043)
    // The current goal asks for a first successful training, with no selectors.
    // The bounded replay ledger is evidence of presence, not an all-time count.
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens[0] === 16043 &&
        tokens[1] === 0 &&
        tokens[2] === 0 &&
        tokens[3] === 1 &&
        condition?.name === 'KiboStarsoulTrain' &&
        condition.type === 0
    )
}

export function potentialTrainingProgressValue(tables, state, tokens) {
    if (!potentialTrainingProgressRule(tables, tokens)) return null
    const rows = state.petPotentialTrainReceipts,
        owner = state.player?.basic_info?.id
    if (rows === undefined) return 0
    if (!Array.isArray(rows) || !positive(owner)) {
        diagnose('unreadable-training-receipts')
        return null
    }
    let unknown = false
    for (const row of rows) {
        try {
            const owned = (guid) => {
                const parsed = parsePetGuid(guid)
                return (
                    typeof guid === 'string' &&
                    parsed.guid === guid &&
                    parsed.type === 2 &&
                    parsed.index > 0 &&
                    parsed.ownerId === owner
                )
            }
            const valid =
                row?.version === 1 &&
                /^[a-f0-9]{64}$/.test(row.key) &&
                owned(row.trainPet) &&
                owned(row.partnerPet) &&
                row.trainPet !== row.partnerPet &&
                positive(row.attribute) &&
                positive(row.previousLevel) &&
                positive(row.level) &&
                row.level > row.previousLevel &&
                uint(row.time) &&
                row.response?.is_success === true &&
                Array.isArray(row.response.reward?.rewards) &&
                row.payloadHash ===
                    digest(
                        JSON.stringify({
                            type: 2,
                            train_pet: row.trainPet,
                            partner_train_pet: row.partnerPet,
                            choose_type: row.attribute,
                        }),
                    )
            if (valid) return 1
            unknown = true
        } catch {
            unknown = true
        }
    }
    if (unknown) {
        diagnose('unverifiable-training-receipt')
        return null
    }
    return 0
}
