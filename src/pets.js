import acquisition from '../configs/pet-acquisition-policy.json' with { type: 'json' }
import { inferredPetGrade } from './pet-grade.js'
import { ErrorCode } from './error-codes.js'
import { recordPetAcquisition } from './pet-catalog.js'
import { appendPets, petView } from './roster-draft.js'
import { observePermanentPetAcquisition } from './pet-acquisition-context.js'
import { randomInt } from 'node:crypto'
import { initialPetSkills } from './skills.js'
import { ensure } from './handlers/common.js'
import { pairs } from './battle.js'
import { initialPetComprehension, repairPetComprehension } from './pet-comprehension.js'
import { initialMountSpeed } from './mounts.js'
import { refreshPetCaressPeriod } from './pet-caress.js'
import { lockedPetBoxes } from './pet-box-locks.js'
import { initialPetSatiety } from './pet-initial-satiety.js'
import { petStarSoulAllocationFloor } from './pet-star-soul-progress.js'
import { planPetGuidAllocation, commitPetGuidAllocation } from './pet-guid.js'
import { requirePetModel } from './pet-model-eligibility.js'
import { initialPetLaborFromPolicy, fixedPetLabor } from './pet-labor.js'
import laborPolicy from '../configs/pet-labor-policy.json' with { type: 'json' }
import { customizedPetAppearanceDefinition, customizedPetAppearance } from './customized-pet-appearance.js'
import { initialPetGenes } from './pet-birth-genes.js'
import { finalizeFlashBirthGenes } from './pet-flash-birth-genes.js'
import { provenHatchAptitudePets } from './hatch-aptitude.js'
import { ownedWirePet, restoreWirePet } from './pet-wire-profile.js'
export { initialPetGenes } from './pet-birth-genes.js'

const oldGradeTables = new WeakMap()
const fixedPetFactors = new Set([1, 3, 4, 5, 201, 229, 230])
export function initialPetLabor(tables, configId) {
    return initialPetLaborFromPolicy(tables, configId, laborPolicy)
}
const talentIndexes = new WeakMap()
function talentIndex(tables) {
    let index = talentIndexes.get(tables)
    if (!index) {
        const rows = tables.get('home_talent')
        index = { byId: new Map(rows.map((row) => [row.talentId, row])), species: new Map() }
        talentIndexes.set(tables, index)
    }
    return index
}
export function initialPetTalents(tables, configId, retained = [], rng = randomInt) {
    const index = talentIndex(tables)
    let groups = index.species.get(configId)
    if (!groups) {
        groups = new Map()
        const spec = tables.find('pet_home_talent', configId)?.talentGroupId
        for (const token of String(spec || '')
            .split('|')
            .filter(Boolean)) {
            const [group, min, max] = token.split('#').map(Number)
            const ids = [...index.byId.values()]
                .filter((t) => t.talentGroupId === group && t.talentLevel >= min && t.talentLevel <= max)
                .map((t) => t.talentId)
            if (ids.length) groups.set(group, ids)
        }
        index.species.set(configId, groups)
    }
    const kept = new Map()
    for (const id of retained) {
        const group = index.byId.get(id)?.talentGroupId
        if (!kept.has(group) && groups.get(group)?.includes(id)) kept.set(group, id)
    }
    if (kept.size || !groups.size) return [...kept.values()]
    const levels = [...groups.values()][rng(groups.size)]
    return [levels[rng(levels.length)]]
}
function templateTalents(tables, value) {
    if (value === undefined || value === 0) return []
    const ids = Array.isArray(value) ? value : typeof value === 'string' ? value.split('|').map(Number) : [value]
    const groups = new Set()
    for (const id of ids) {
        const row = talentIndex(tables).byId.get(id)
        ensure(
            row && !groups.has(row.talentGroupId),
            'Invalid or conflicting customized pet home talent',
            ErrorCode.GameConfig,
        )
        groups.add(row.talentGroupId)
    }
    return ids
}
const lockRules = new WeakMap()
export function initialPetLock(tables, pet) {
    if (pet.special || pet.colorful || pet.color) return true
    let rule = lockRules.get(tables)
    if (!rule) {
        const read = (title) => Number(tables.get('game').find((r) => r.title === title)?.value)
        rule = { rare: read(acquisition.lockRare), stage: read(acquisition.lockStage) }
        ensure(
            Object.values(rule).every((n) => Number.isSafeInteger(n) && n > 0),
            'Invalid initial pet lock rules',
            ErrorCode.GameConfig,
        )
        lockRules.set(tables, rule)
    }
    const stage = Number(BigInt(pet.soul_link_level || 0) >> 32n) || 1
    return stage >= rule.stage || tables.find('pet', pet.config_id).petrare >= rule.rare
}
export function petGrade(tables, pet) {
    return inferredPetGrade(tables, pet) ?? previousPetGrade(tables, pet)
}

// The previous estimate also identifies unmodified scores on first login.
// Cache its shared constants and preserve the original operation order.
export function previousPetGrade(tables, pet) {
    const config = tables.find('pet', pet.config_id)
    if (!config) return 1
    let model = oldGradeTables.get(tables)
    if (!model) {
        const value = (title) => tables.get('game').find((row) => row.title === title)?.value
        model = {
            coefficients: pairs(value('PET_GRADE_ATTR_SCORE')),
            ratios: new Set(
                tables
                    .get('battle_info')
                    .filter((row) => row.isRatio > 0)
                    .map((row) => row.attrVal),
            ),
            elementWeight: Number(value('PET_GRADE_ATTR_ELE_SCORE')) || 0,
            elementIds: String(value('PET_GRADE_ATTR_ELE_BATTLEINFO_ID') || '')
                .split('|')
                .map(Number),
            minimum: Number(value('PET_GRADE_SCORE_MIN')) || 1,
        }
        oldGradeTables.set(tables, model)
    }
    const { coefficients, ratios, elementWeight, elementIds, minimum } = model
    const base = pairs(tables.find('template_value', config.id)?.baseAttribute)
    const growth = pairs(tables.find('template_value', 5001000 + (pet.lv || 1))?.baseAttribute)
    const values = new Map()
    for (const [id, value] of base)
        if (growth.has(id)) values.set(id, (value * growth.get(id)) / (fixedPetFactors.has(id) ? 10000 : 1))
    let score = Number(config.gradeScore) || 0
    for (const [id, weight] of coefficients) {
        let value = values.get(id) || 0
        if (ratios.has(id)) value /= 10000
        if (id === 8) value = Math.max(0, value - 1)
        score += (value * weight) / 10000
    }
    for (const id of elementIds) {
        let value = values.get(id) || 0
        if (ratios.has(id)) value /= 10000
        score += (value * elementWeight) / 10000
    }
    for (const gene of pet.gene_infos || []) score += Number(tables.find('pet_dna', gene.gene_id)?.gradeScore) || 0
    return Math.min(99999, Math.max(minimum, Math.floor(score)))
}
function correctedScore(tables, pet) {
    if (
        pet?.type !== 1 ||
        pet.trial ||
        pet.trail ||
        pet.is_trial ||
        pet.abyss ||
        !Array.isArray(pet.comprehension) ||
        !Array.isArray(pet.gene_infos)
    )
        return
    const score = inferredPetGrade(tables, pet)
    if (score !== undefined && score !== pet.grade && previousPetGrade(tables, pet) === pet.grade) return score
}
export function repairPetProfiles(tables, state, now) {
    let changed = false
    const migrate = state.petGradeMigration === undefined
    const trustedAptitude = provenHatchAptitudePets(state)
    for (const pet of state.pets) {
        const config = tables.find('pet', pet.config_id)
        if (!config) continue
        // Earlier capture imports saved the wire type on boxed permanent pets.
        // Reuse the existing login pass; never touch an active proposal's proof.
        if (
            pet.type === 0 &&
            pet.box_id > 0 &&
            !state.petMutation?.pets?.[pet.guid]?.pending &&
            ownedWirePet(pet, state.player?.basic_info?.id)
        ) {
            restoreWirePet(tables, pet)
            changed = true
        }
        if (ensurePetName(tables, pet, config)) changed = true
        if (now !== undefined && refreshPetCaressPeriod(tables, state, pet, now)) changed = true
        // PetDuelStore.getPetName indexes by PetItem:isSpecialPet(), which returns
        // this numeric color field directly. An omitted normal color becomes nil.
        if (!Number.isInteger(pet.color)) {
            pet.color = 0
            changed = true
        }
        const repairedAptitude = repairPetComprehension(tables, pet, { trustedBirth: trustedAptitude.has(pet.guid) })
        if (repairedAptitude) changed = true
        // Empty is a valid retained genome, not permission to roll new genes
        // on login. Existing trained/full genomes are never regenerated here.
        if (pet.gene_infos === undefined) {
            pet.gene_infos = []
            changed = true
        }
        ensure(Array.isArray(pet.gene_infos), 'Malformed saved pet gene list', ErrorCode.GameConfig)
        const unlocked = Math.ceil(Math.max(0, ...pet.gene_infos.map((g) => g.pos)) / 2)
        if (!Number.isInteger(pet.gene_state) || pet.gene_state < unlocked) {
            pet.gene_state = unlocked
            changed = true
        }
        if (!Number.isInteger(pet.grade) || pet.grade <= 0) {
            pet.grade = petGrade(tables, pet)
            changed = true
        } else if (migrate && !repairedAptitude) {
            const score = correctedScore(tables, pet)
            if (score !== undefined) {
                pet.grade = score
                changed = true
            }
        }
        if (!Array.isArray(pet.labor_infos)) {
            pet.labor_infos = initialPetLabor(tables, pet.config_id)
            changed = true
        }
        if (!Array.isArray(pet.talent_id)) {
            pet.talent_id = initialPetTalents(tables, pet.config_id)
            changed = true
        }
        const mount = tables.find('mount', pet.config_id)
        if (mount && (!Number.isInteger(pet.speed) || pet.speed <= 0)) {
            pet.speed = initialMountSpeed(tables, mount)
            changed = true
        }
    }
    if (migrate) {
        // A sealed preview is checked again on capture. Keep both copies in
        // sync, without rerolling the specimen or accepting an arbitrary score.
        let previews
        for (const [id, preview] of Object.entries(state.petCatchPreviews ?? {})) {
            if (!preview?.profile || preview.grade !== preview.profile.grade) continue
            const grade = correctedScore(tables, preview.profile)
            if (grade === undefined) continue
            previews ??= { ...state.petCatchPreviews }
            previews[id] = { ...preview, grade, profile: { ...preview.profile, grade } }
        }
        if (previews) state.petCatchPreviews = previews
        state.petGradeMigration = 1
    }
    if (changed) state.petRevision = (state.petRevision || 0) + 1
    return changed
}
export function ensurePetName(tables, pet, config = tables.find('pet', pet.config_id)) {
    if (pet.pet_name) return false
    ensure(config, 'Missing pet name configuration', ErrorCode.PetConfNotExist)
    ensure(typeof config.name === 'string' && config.name.trim(), 'Missing pet name', ErrorCode.GameConfig)
    pet.pet_name = Buffer.from(config.name, 'utf8').toString('base64')
    return true
}
// 6517.feature indexes pet_hobby (sparse IDs), not the species feature
// tags or the builder's nine aptitude weights. Roll only at construction.
const hobbyPools = new WeakMap()
function birthHobby(tables, draw) {
    let pool = hobbyPools.get(tables)
    if (!pool) {
        pool = tables.get('pet_hobby').map((row) => row.id)
        ensure(
            acquisition.permanentHobby === 'uniform-current-rows' &&
                pool.length > 0 &&
                pool.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff) &&
                new Set(pool).size === pool.length,
            'Invalid pet hobby configuration',
            ErrorCode.GameConfig,
        )
        hobbyPools.set(tables, pool)
    }
    return pool[draw(pool.length)]
}

export function petData(tables, configId, guid, box, builderRuleId = 1001, rng = randomInt, context = {}) {
    const config = tables.find('pet', configId)
    ensure(config && tables.find('template_value', configId), 'Missing pet configuration', ErrorCode.PetConfNotExist)
    const pet = {
        guid: String(guid),
        pet_name: Buffer.from(config.name, 'utf8').toString('base64'),
        config_id: configId,
        feature: context.temporary ? 1 : birthHobby(tables, context.hobbyRng ?? randomInt),
        color: 0,
        comprehension: initialPetComprehension(tables, builderRuleId, rng, {
            enforceRange: context.aptitudeRange === true,
        }),
        inherent_skills: initialPetSkills(config),
        lv: 1,
        rank: 1,
        exp: 0,
        base_lv: 1,
        favor_lv: 1,
        favor_val: 0,
        is_lock: true,
        box_id: box,
        type: 1,
        satiety_val: initialPetSatiety(tables, configId, context),
        hero_id: '0',
        roulette_pos: 0,
    }
    const mount = tables.find('mount', configId)
    if (mount) pet.speed = initialMountSpeed(tables, mount, rng)
    pet.gene_infos = initialPetGenes(tables, config, context.geneRuleId ?? builderRuleId, rng, context.genePools)
    pet.gene_state = Math.ceil(pet.gene_infos.length / 2)
    pet.grade = petGrade(tables, pet)
    pet.labor_infos =
        context.wildCatchLabor === true
            ? initialPetLaborFromPolicy(tables, configId, laborPolicy, rng)
            : initialPetLabor(tables, configId)
    pet.talent_id = initialPetTalents(tables, configId, [], context.talentRng)
    return pet
}
function allocatePets(tables, state, configId, count, factory) {
    requirePetModel(tables, { config_id: configId })
    const boxCount = Number(tables.get('game').find((r) => r.title === 'PET_BOX_NUM')?.value),
        boxSize = Number(tables.get('game').find((r) => r.title === 'PET_BOX_LIMIT')?.value)
    ensure(
        Number.isInteger(boxCount) && boxCount > 0 && Number.isInteger(boxSize) && boxSize > 0 && boxSize < 100,
        'Invalid pet box limits',
        ErrorCode.GameConfig,
    )
    ensure(Number.isInteger(count) && count > 0, 'Invalid pet creation count')
    const roster = petView(state)
    ensure(roster.length + count <= boxCount * boxSize, 'Pet boxes are full', ErrorCode.BagPetFullForAdd)
    const used = new Set(roster.map((p) => p.box_id)),
        locked = new Set(lockedPetBoxes(tables, state)),
        slots = []
    for (let box = 1; box <= boxCount && slots.length < count; box++)
        for (let slot = 1; slot <= boxSize && slots.length < count; slot++) {
            const id = box * 100 + slot
            if (!locked.has(box) && !used.has(id)) slots.push(id)
        }
    ensure(slots.length >= count, 'No free unlocked pet slot', ErrorCode.BagPetFullForAdd)
    // Validate retained attainment facts as well as reserving their identities.
    // The canonical allocator reads middle24, never the owner's low32 bits.
    petStarSoulAllocationFloor(tables, state)
    const plan = planPetGuidAllocation(tables, state, count),
        created = plan.guids.map((guid, index) => factory(guid, slots[index])),
        boxes = [...new Set(slots.slice(0, count).map((slot) => Math.floor(slot / 100)))]
            .filter((box) => !state.petBoxes.some((saved) => saved.id === box))
            .map((box) => ({ id: box, box_name: Buffer.from(`奇波小屋${box}`).toString('base64') }))
    commitPetGuidAllocation(
        state,
        plan,
        'acquired',
        created.map(() => configId),
    )
    state.petBoxes.push(...boxes)
    for (const pet of created) pet.is_lock = initialPetLock(tables, pet)
    appendPets(state, created)
    recordPetAcquisition(tables, state, configId)
    state.petRevision = (state.petRevision || 0) + 1
    for (const pet of created) observePermanentPetAcquisition(state, pet)
    return created
}
export function createPets(tables, state, configId, count, builderRuleId = 1001, rng = undefined, context = {}) {
    return allocatePets(tables, state, configId, count, (guid, box) =>
        petData(tables, configId, guid, box, builderRuleId, rng, context),
    )
}
// A wild specimen has already been rolled and published. Allocation must not
// roll another pet (including invisible labor/mount data) and then overwrite it.
export function createPetFromSpecimen(tables, state, specimen) {
    ensure(
        specimen && typeof specimen === 'object' && !Array.isArray(specimen),
        'Invalid catch specimen',
        ErrorCode.GameConfig,
    )
    const profile = structuredClone(specimen),
        attributes = tables.get('pet_learningenum').map((row) => row.attributeEnum),
        comprehension = profile.comprehension,
        genes = profile.gene_infos,
        maxGenes = Number(tables.get('game').find((row) => row.title === 'PET_DNA_MAX_NUM')?.value)
    ensure(
        Number.isSafeInteger(profile.config_id) &&
            profile.config_id > 0 &&
            Array.isArray(comprehension) &&
            comprehension.length === attributes.length &&
            new Set(comprehension.map((row) => row.attr_id)).size === attributes.length &&
            attributes.every((id) =>
                comprehension.some(
                    (row) =>
                        row.attr_id === id &&
                        Number.isSafeInteger(row.level) &&
                        row.level >= 1 &&
                        row.level <= 9 &&
                        Number.isSafeInteger(row.value) &&
                        row.value >= 0,
                ),
            ) &&
            Array.isArray(genes) &&
            Number.isSafeInteger(maxGenes) &&
            maxGenes > 0 &&
            genes.length <= maxGenes &&
            new Set(genes.map((gene) => gene.pos)).size === genes.length &&
            genes.every(
                (gene) =>
                    Number.isSafeInteger(gene.pos) &&
                    gene.pos >= 1 &&
                    gene.pos <= maxGenes &&
                    Number.isSafeInteger(gene.gene_lv) &&
                    gene.gene_lv > 0 &&
                    tables.find('pet_dna', gene.gene_id) &&
                    tables.find('skill', gene.gene_id),
            ) &&
            profile.grade === petGrade(tables, profile),
        'Invalid published catch specimen attributes',
        ErrorCode.GameConfig,
    )
    return allocatePets(tables, state, profile.config_id, 1, (guid, box_id) => ({
        ...profile,
        guid,
        box_id,
        work_status: 0,
        work_build: 0,
        capacity_id: 0,
        station_lock: false,
    }))[0]
}
export function customizedPetRewardDefinition(tables, customizedId) {
    const config = tables.find('pet_customized', customizedId)
    ensure(
        config &&
            tables.find('pet', config.petId) &&
            tables.find('template_value', config.petId) &&
            tables.find('pet_builder_rule', config.builderRule || 1001) &&
            Number.isInteger(config.level) &&
            config.level > 0 &&
            config.skillType === 0 &&
            config.skillCountType === 0 &&
            [0, 1].includes(config.talentDnaType) &&
            [0, 1].includes(config.dnaType),
        'Unsupported customized pet configuration',
        ErrorCode.GameConfig,
    )
    const appearance = customizedPetAppearanceDefinition(tables, config)
    const levels = new Map(
        String(config.petAttr || '')
            .split('|')
            .filter(Boolean)
            .map((token) => token.split('#').map(Number)),
    )
    const attributes = tables.get('pet_learningenum').map((row) => row.attributeEnum)
    ensure(
        levels.size === attributes.length && attributes.every((id) => Number.isInteger(levels.get(id))),
        'Invalid customized pet aptitudes',
        ErrorCode.GameConfig,
    )
    const upgrades = tables.get('pet_talent_upgrade')
    const comprehensionRows = attributes.map((attr_id) => {
        const level = levels.get(attr_id),
            row = upgrades.find((x) => x.attrId === attr_id && x.level === level)
        ensure(
            row && Number.isInteger(row.InterA) && Number.isInteger(row.InterB) && row.InterA <= row.InterB,
            'Invalid customized pet aptitude value',
            ErrorCode.GameConfig,
        )
        return { attr_id, level, minimum: row.InterA, maximum: row.InterB }
    })
    const fixedGenes = [
        ...(config.talentDnaType === 1 ? [config.talentDna] : []),
        ...(config.dnaType === 1
            ? String(config.dna || '')
                  .split('|')
                  .filter(Boolean)
                  .map(Number)
            : []),
    ]
    const maxGenes = Number(tables.get('game').find((row) => row.title === 'PET_DNA_MAX_NUM')?.value) || 8
    ensure(
        new Set(fixedGenes).size === fixedGenes.length &&
            fixedGenes.length <= maxGenes &&
            fixedGenes.every((id) => Number.isInteger(id) && tables.find('pet_dna', id) && tables.find('skill', id)),
        'Invalid customized pet genes',
        ErrorCode.GameConfig,
    )
    ensure(
        [config.laborScoreType, config.mountType].every(
            (mode) => Number.isSafeInteger(mode) && mode >= 0 && mode <= 0xffffffff,
        ),
        'Malformed customized pet labor or mount mode',
        ErrorCode.GameConfig,
    )
    ensure(
        [0, 1].includes(config.laborScoreType) && [0, 1].includes(config.mountType),
        'Customized pet labor or mount mode is not implemented',
        ErrorCode.InvalidProtoID,
    )
    let labor
    if (config.laborScoreType === 1) {
        labor = fixedPetLabor(tables, config.petId, config.laborScore, laborPolicy)
    }
    if (config.mountType === 1)
        ensure(
            Number.isSafeInteger(config.mountSpeed) && config.mountSpeed > 0 && config.mountSpeed <= 0xffffffff,
            'Invalid customized pet mount speed',
            ErrorCode.GameConfig,
        )
    const talents = templateTalents(tables, config.homeTalent)
    return { config, comprehensionRows, fixedGenes, maxGenes, labor, appearance, talents }
}
function customizedComprehension(comprehensionRows) {
    return comprehensionRows.map(({ attr_id, level, minimum, maximum }) => ({
        attr_id,
        level,
        value: minimum === maximum ? minimum : randomInt(minimum, maximum + 1),
        init_level: level,
        cur_exp: 0,
    }))
}
function decorateCustomizedPet(
    tables,
    pet,
    { config, fixedGenes, maxGenes, labor, appearance, talents },
    comprehension,
) {
    pet.customized_id = config.id
    pet.lv = config.level
    pet.comprehension = comprehension.map((row) => ({ ...row }))
    if (config.talentDnaType === 1 || config.dnaType === 1) {
        const ids =
            config.dnaType === 1
                ? fixedGenes
                : [...new Set([...fixedGenes, ...pet.gene_infos.map((g) => g.gene_id)])].slice(0, maxGenes)
        pet.gene_infos = ids.map((gene_id, index) => ({ pos: index + 1, gene_id, gene_lv: 1 }))
        pet.gene_state = Math.ceil(ids.length / 2)
    }
    pet.can_not_release = config.isRelease === 0
    if (labor) pet.labor_infos = labor.map((row) => ({ ...row }))
    // Explicit template field; home_talent is keyed by talentId, not id.
    // This local generation rule replaces the base random/default list.
    if (talents.length) pet.talent_id = [...talents]
    if (config.mountType === 1) pet.speed = config.mountSpeed
    Object.assign(pet, customizedPetAppearance(tables, appearance, pet))
    finalizeFlashBirthGenes(tables, pet, { fixed: config.dnaType === 1 })
    pet.grade = petGrade(tables, pet)
    return pet
}
// Pure profile construction: no account, slot, GUID sequence or acquisition
// record is touched. Uses the same customization rules as actual rewards.
export function customizedPetData(tables, customizedId, guid = '0', box = 0, context = {}) {
    const definition = customizedPetRewardDefinition(tables, customizedId)
    return decorateCustomizedPet(
        tables,
        petData(tables, definition.config.petId, guid, box, definition.config.builderRule || 1001, undefined, {
            ...context,
            geneRuleId: definition.config.builderRule || context.geneRuleId || 1001,
        }),
        definition,
        customizedComprehension(definition.comprehensionRows),
    )
}
export function createCustomizedPets(tables, state, customizedId, count) {
    const definition = customizedPetRewardDefinition(tables, customizedId),
        comprehension = customizedComprehension(definition.comprehensionRows),
        { config } = definition,
        pets = createPets(tables, state, config.petId, count, config.builderRule || 1001)
    for (const pet of pets) {
        decorateCustomizedPet(tables, pet, definition, comprehension)
        pet.is_lock = initialPetLock(tables, pet)
    }
    return pets
}
