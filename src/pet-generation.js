import { randomInt } from 'node:crypto'
import { hatchWeightedChoice, hatchStarPalettes, hatchVariantPool } from './hatch-effects.js'
import { initialPetGenes } from './pet-birth-genes.js'
import { finalizeFlashBirthGenes } from './pet-flash-birth-genes.js'
import { petGrade } from './pets.js'
import { petGeneration } from './pet-generation-settings.js'

const models = new WeakMap()
function appearancePools(tables, id) {
    if (!models.has(tables)) models.set(tables, new Map())
    const cache = models.get(tables)
    if (!cache.has(id)) {
        const pet = tables.find('pet', id)
        const variants = pet?.petSpecial ? hatchVariantPool(tables, id, true) : []
        const stars = pet?.petColorParam ? hatchStarPalettes(tables, id, true) : []
        cache.set(id, { variants, stars })
    }
    return cache.get(id)
}

// Normalize only over supported, non-zero types. Never invent a palette or unit model.
export function rollPetAppearance(tables, id, settings, rng = randomInt) {
    const { variants, stars } = appearancePools(tables, id)
    const options = settings.weights.map((weight, id) => ({ id, weight })).filter(row =>
        row.weight && (row.id >= 4 ? stars.length : [1, 3].includes(row.id) ? variants.length : true))
    const special = options.length
        ? hatchWeightedChoice(options, rng, 'GM appearance')
        : settings.weights[3] + settings.weights[5] > 0 ? 2 : 0
    return {
        special,
        color: [1, 3].includes(special) ? hatchWeightedChoice(variants, rng, 'variant') : 0,
        colorful: special >= 4 ? hatchWeightedChoice(stars, rng, 'star') : 0,
    }
}

// WorldObj has room for a single special_index per group. Keep this visible
// member's exact palette for capture. Other members roll at first inspection.
export function markRandomHabitat(tables, group, roster, source, existing = false) {
    const settings = petGeneration.get()
    if (existing) {
        if (source.pet_marker?.revision === settings.revision) return
        // Respect special spawns that came from outside this GM setting.
        if (!source.pet_marker && group.special_type) return
        if (source.pet_marker) {
            delete group.special_index
            delete group.special_type
            delete group.color
            delete group.colorful
        }
    }
    delete source.pet_marker
    if (!settings.wild) return
    for (const slot of group.world_indexes) {
        const pack = tables.find('enemy_pack', roster[slot])
        const enemy = pack && tables.find('enemy', pack.enemyId)
        if (!enemy?.petId || pack.uncatchableType === 1 || enemy.petCategory === 30 ||
            !tables.find('pet', enemy.petId)?.IsCatch) continue
        const result = rollPetAppearance(tables, enemy.petId, settings)
        source.pet_marker = { revision: settings.revision, slot, pet: enemy.petId }
        if (result.special) Object.assign(group, {
            special_index: slot, special_type: result.special, color: result.color, colorful: result.colorful,
        })
        break
    }
}

export function wildAppearance(tables, state, id, petId, settings) {
    const uid = BigInt(id)
    if (uid >> 56n === 3n && !state.sharedTeamRun) {
        const record = state.worldObjects?.[state.world.map_id + ':' + (uid & 0xffffffffn)]
        const marker = record?.claims?.random_habitat?.pet_marker
        const group = record?.expand_data?.random_battle_group
        if (group && marker?.revision === settings.revision && marker.pet === petId &&
            marker.slot === Number((uid >> 32n) & 0xffffffn))
            return { special: group.special_type ?? 0, color: group.color ?? 0, colorful: group.colorful ?? 0 }
    }
    return rollPetAppearance(tables, petId, settings)
}

// Only tune newly generated profiles. Keep the source's pool, innate gene,
// flash guarantee and actual score formula. Never reroll an owned pet.
export function tuneNewPet(tables, pet, settings, ruleId, pools, rng = randomInt) {
    for (const attr of pet.comprehension) {
        if (attr.level >= settings.aptitude) continue
        const curve = tables.get('pet_talent_upgrade').find(row =>
            row.attrId === attr.attr_id && row.level === settings.aptitude)
        if (!curve) continue
        attr.init_level = attr.level = curve.level
        attr.value = curve.InterA === curve.InterB ? curve.InterA : curve.InterA + rng(curve.InterB - curve.InterA + 1)
        attr.cur_exp = 0
    }
    const config = tables.find('pet', pet.config_id)
    let best, guarantee
    for (let i = 0; i < settings.scoreRolls; i++) {
        const genes = i === 0 && !settings.geneQuality && !settings.geneCount
            ? pet.gene_infos : initialPetGenes(tables, config, ruleId, rng, pools, settings)
        const candidate = { ...pet, gene_infos: genes, gene_state: Math.ceil(genes.length / 2) }
        const flash = finalizeFlashBirthGenes(tables, candidate, { rng })
        candidate.grade = petGrade(tables, candidate)
        if (!best || candidate.grade > best.grade) {
            best = candidate
            guarantee = flash
        }
    }
    Object.assign(pet, best)
    return guarantee
}
