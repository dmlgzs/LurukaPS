const caches = new WeakMap(),
    warned = new Set()
export const NPC_ORIGINAL_COST_SOURCE = 'template-value-by-pet-config-id-attribute304-v1'

// KiBoDuelStore.GetPetOriginalCost0601bba3 and PagePetDuel.GetPetCost0601d7f6
// index template_value by pet configuration ID, not the arena base template.
export function npcOriginalPetCost(tables, petId) {
    if (!Number.isSafeInteger(petId) || petId <= 0 || !tables.find('pet', petId)) return null
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    if (cache.has(petId)) return cache.get(petId)
    const text = tables.find('template_value', petId)?.baseAttribute,
        fields = typeof text === 'string' ? text.split('|').filter((part) => part.split('#')[0] === '304') : [],
        pair = fields.length === 1 ? fields[0].split('#') : [],
        value = pair.length === 2 && pair[1].trim() !== '' ? Number(pair[1]) : NaN,
        cost = Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff ? value : null
    if (cost === null && !warned.has(petId)) {
        warned.add(petId)
        try {
            console.warn(
                '[npc-original-cost] ' + JSON.stringify({ petId, action: 'keep-entry-skip-unproven-cost-fact' }),
            )
        } catch {}
    }
    cache.set(petId, cost)
    return cost
}
