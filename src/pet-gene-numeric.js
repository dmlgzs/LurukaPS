import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { petGeneSlots } from './pet-gene-slots.js'
import { petAttributePairs } from './pet-attribute-pairs.js'
const caches = new WeakMap()
function data(tables) {
    if (caches.has(tables)) return caches.get(tables)
    const { unlock } = petGeneSlots(tables)
    const result = {
        unlock,
        skills: new Map(tables.get('skill').map((r) => [r.id, r])),
        attrs: new Map(tables.get('skillsub_attrup').map((r) => [r.id, r])),
    }
    caches.set(tables, result)
    return result
}
export function numericGeneAttributes(tables, pet) {
    const { unlock, skills, attrs } = data(tables),
        result = new Map()
    ensure(Array.isArray(pet.gene_infos ?? []), 'Invalid saved gene list', ErrorCode.GameConfig)
    for (const gene of pet.gene_infos ?? []) {
        if ((pet.lv ?? 1) < (unlock.get(gene.pos) ?? 0) || skills.get(gene.gene_id)?.skillType !== 2) continue
        // Matches getPetGeneExtraAttr: a missing numeric subtable contributes no
        // attribute. Current edible genes are checked strictly before consumption.
        for (const [id, amount] of petAttributePairs(tables, attrs.get(gene.gene_id), 'attributeList')) {
            const total = (result.get(id) ?? 0) + amount
            ensure(Number.isSafeInteger(total), 'Numeric gene attribute overflow', ErrorCode.GameConfig)
            result.set(id, total)
        }
    }
    return result
}
