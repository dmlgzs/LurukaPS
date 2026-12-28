import { parsePetGuid } from './pet-guid.js'
import { skillLevelIndex } from './skill-level-index.js'
import { petGeneSlots } from './pet-gene-slots.js'

// Inverse of presentProfile's PT_NORMAL projection, only for owned 6517
// records. Actor type 2 in the GUID is distinct from PT_TRIAL on the wire.
export function ownedWirePet(pet, owner) {
    if (pet.trial || pet.trail || pet.is_trial || pet.abyss || (pet.type ?? 0) !== 0) return false
    const id = parsePetGuid(pet.guid)
    return id.type === 2 && id.ownerId === owner && id.index > 0
}

// Both directions use the same catalogue. Future levelled genes must
// retain their explicit level, even if their current level happens to be 1.
const fixedGenes = new WeakMap()
function fixedGeneIds(tables) {
    let ids = fixedGenes.get(tables)
    if (!ids) {
        const levels = skillLevelIndex(tables)
        const first = levels.get(1)
        ids = new Set()
        for (const { id } of tables.get('pet_dna')) {
            if (first?.get(id)?.canUp === 0) ids.add(id)
        }
        for (const [level, rows] of levels) {
            if (level === 1) continue
            for (const id of ids) if (rows.has(id)) ids.delete(id)
        }
        fixedGenes.set(tables, ids)
    }
    return ids
}

export function presentWireGenes(tables, pet) {
    const genes = pet.gene_infos
    if (!genes?.length || pet.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss) return genes
    const ids = fixedGeneIds(tables)
    return genes.map((gene) => (gene?.gene_lv === 1 && ids.has(gene.gene_id) ? { ...gene, gene_lv: 0 } : gene))
}

// The current client records geneLv=0 in 6517 and skillLv=1 for the
// same DNA in module 5 of 10006. Only infer the sole fixed skill level.
// Preserve unfamiliar levels, malformed layouts and all extra fields.
export function restoreWirePet(tables, pet) {
    pet.type = 1
    const genes = pet.gene_infos
    if (!Array.isArray(genes) || !genes.length || genes.length > petGeneSlots(tables).maximum) return
    const ordered = genes.toSorted((a, b) => a?.pos - b?.pos)
    if (!ordered.every((gene, i) => gene?.pos === i + 1)) return
    const ids = fixedGeneIds(tables)
    pet.gene_infos = ordered.map((gene) =>
        (gene.gene_lv ?? 0) === 0 && ids.has(gene.gene_id) ? { ...gene, gene_lv: 1 } : gene,
    )
}
