import { catchCardDefinition } from './pet-catch-policy.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
function identity(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) return null
    const n = BigInt(value)
    return n <= 0xffffffffffffffffn ? n : null
}

// LOGIN only, after permanent GUID/reference migration and before the full pet
// snapshot. A historical successful-catch receipt is not a new catch/payment.
export function repairCaptureCardOrigins(tables, state) {
    const owner = state.player?.basic_info?.id,
        pets = state.pets ?? [],
        ledger = state.petCaptureResults,
        reasons = {},
        sources = new Map(),
        owned = new Map(),
        cards = new Map()
    let repaired = 0
    const issue = (reason) => {
        reasons[reason] = (reasons[reason] ?? 0) + 1
    }
    if (ledger === undefined) return 0
    if (!object(ledger)) issue('malformed-capture-ledger')
    else if (positive(owner) && Array.isArray(pets)) {
        for (const pet of pets) {
            const id = identity(pet?.guid)
            if (
                !id ||
                id >> 56n !== 2n ||
                Number(id & 0xffffffffn) !== owner ||
                ((id >> 32n) & 0xffffffn) === 0n ||
                ![undefined, 0, 1].includes(pet.type) ||
                pet.trial ||
                pet.trail ||
                pet.is_trial ||
                pet.abyss
            )
                continue
            owned.set(pet.guid, pet)
        }
        for (const [key, row] of Object.entries(ledger)) {
            const pet = object(row) && owned.get(row.guid)
            if (!pet) continue // Released/foreign/trial history cannot repair a current owned instance.
            let evidence = sources.get(row.guid)
            if (!evidence) sources.set(row.guid, (evidence = { items: new Set(), invalid: false }))
            const target = identity(key.startsWith('history:') ? key.slice(8) : key)
            // Old GUID migration rewrites receipt.guid but intentionally retains
            // historical map keys. The suffix is not an ownership assertion.
            const namespace = target && (key.startsWith('history:') || [3n, 4n, 7n].includes(target >> 56n))
            let valid =
                namespace &&
                positive(row.pet_id) &&
                row.pet_id === pet.config_id &&
                positive(row.item_id) &&
                positive(row.map_id) &&
                positive(row.time)
            if (valid && !cards.has(row.item_id)) {
                try {
                    catchCardDefinition(tables, row.item_id)
                    cards.set(row.item_id, true)
                } catch (error) {
                    if (!error?.code) throw error
                    cards.set(row.item_id, false)
                }
            }
            valid &&= cards.get(row.item_id) === true
            if (!valid) {
                evidence.invalid = true
                issue('unproven-capture-receipt')
            } else evidence.items.add(row.item_id)
        }
        const restored = new Map()
        for (const [guid, evidence] of sources) {
            if (evidence.invalid) continue
            if (evidence.items.size !== 1) {
                issue('conflicting-capture-cards')
                continue
            }
            const pet = owned.get(guid),
                item = [...evidence.items][0]
            if (pet.catch_item === undefined || pet.catch_item === 0) {
                restored.set(guid, item)
            } else if (pet.catch_item !== item) issue('existing-origin-disagrees')
        }
        if (restored.size) {
            state.pets = pets.map((pet) =>
                restored.has(pet.guid) ? { ...pet, catch_item: restored.get(pet.guid) } : pet,
            )
            state.petRevision = (state.petRevision ?? 0) + 1
            repaired = restored.size
        }
    }
    if (repaired || Object.keys(reasons).length)
        console.warn(
            '[capture-card-origin]',
            JSON.stringify({
                event: 'login-repair-projection',
                accountId: owner,
                projected: repaired,
                skipped: reasons,
            }),
        )
    return repaired
}
