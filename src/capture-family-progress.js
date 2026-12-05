import { captureTalentFacts } from './capture-talent-progress.js'
import { parsePetGuid } from './pet-guid.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason, id = '') {
    const key = reason + ':' + id
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[capture-family-progress] ' +
                JSON.stringify({ reason, id, action: 'preserve-history-exclude-unproven-catch' }),
        )
    } catch {
        // An optional achievement must not interfere with a valid operation.
    }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const rows = tables.get('pet_rank'),
        byPet = new Map(),
        groups = new Set()
    for (const row of rows) {
        if (!positive(row.petId) || !positive(row.petGroup) || byPet.has(row.petId)) {
            diagnose('invalid-current-family-catalogue')
            models.set(tables, null)
            return null
        }
        byPet.set(row.petId, row.petGroup)
        groups.add(row.petGroup)
    }
    const result = rows.length ? { byPet, groups } : null
    models.set(tables, result)
    return result
}
export function captureFamilyRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 3 ||
        !tokens.every(uint) ||
        tokens[0] !== 15043 ||
        !positive(tokens[2]) ||
        tables.find('common_condition', 15043)?.name !== 'CatchKiboStage'
    )
        return false
    const catalogue = model(tables)
    return !!catalogue && (tokens[1] === 0 || catalogue.groups.has(tokens[1]))
}
export function captureFamilyValue(tables, state, tokens, facts = new Map()) {
    if (!captureFamilyRule(tables, tokens)) return null
    const key = 'committed-capture-family-counts'
    if (!facts.has(key)) {
        const owner = state.player?.basic_info?.id,
            counts = new Map(),
            catalogue = model(tables)
        let source
        try {
            source = captureTalentFacts(state)
        } catch {
            diagnose('unverifiable-successful-capture-history')
        }
        if (!source || !positive(owner)) {
            facts.set(key, null)
            return null
        }
        // The existing first-success CatchPet producer seals one record per
        // permanent pet GUID. It survives release, evolution and spawn reuse;
        // current inventory, recordPets and the replaceable target cache do not.
        for (const [guid, row] of Object.entries(source.captures)) {
            try {
                const identity = parsePetGuid(guid),
                    family = row.family_id === undefined ? catalogue.byPet.get(row.pet_id) : row.family_id
                if (identity.type !== 2 || identity.ownerId !== owner || identity.guid !== guid) {
                    diagnose('invalid-capture-owner', guid)
                    continue
                }
                if (!positive(family)) {
                    diagnose('historical-capture-family-unavailable', String(row.pet_id))
                    continue
                }
                counts.set(family, Math.min(0xffffffff, (counts.get(family) ?? 0) + 1))
            } catch {
                diagnose('invalid-capture-identity', guid)
            }
        }
        facts.set(key, counts)
    }
    const counts = facts.get(key)
    if (!counts) return null
    // Zero selects the greatest one-family count, never the sum of families.
    return tokens[1] ? (counts.get(tokens[1]) ?? 0) : Math.max(0, ...counts.values())
}
