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

// The current client records geneLv=0 in 6517 and skillLv=1 for the
// same DNA in module 5 of 10006. Only infer the sole fixed skill level.
// Preserve unfamiliar levels, malformed layouts and all extra fields.
export function restoreWirePet(tables, pet) {
    pet.type = 1
    const genes = pet.gene_infos
    if (!Array.isArray(genes) || !genes.length || genes.length > petGeneSlots(tables).maximum) return
    const ordered = genes.toSorted((a, b) => a?.pos - b?.pos)
    if (!ordered.every((gene, i) => gene?.pos === i + 1)) return
    const levels = skillLevelIndex(tables)
    pet.gene_infos = ordered.map((gene) => {
        if (
            (gene.gene_lv ?? 0) !== 0 ||
            !tables.find('pet_dna', gene.gene_id) ||
            levels.get(1)?.get(gene.gene_id)?.canUp !== 0
        )
            return gene
        for (const [lv, rows] of levels) if (lv !== 1 && rows.has(gene.gene_id)) return gene
        return { ...gene, gene_lv: 1 }
    })
}
