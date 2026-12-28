import { reserveHatchCard, completeHatchCard, settleHatchCardAppearance } from './hatch-cards.js'
import { petGeneration, checkedGeneration } from './pet-generation-settings.js'
import { rollPetAppearance, tuneNewPet } from './pet-generation.js'
import { sealHatchAffixProbability, resolvedHatchAffixProbability } from './hatch-affix-probability.js'
import {
    validateHatchEffects,
    hatchEffects,
    hatchSeed,
    hatchRandom,
    applyHatchEffects,
    recordHatchReceipt,
    retainHatchSeed,
    hatchGenerationVersion,
} from './hatch-effects.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { selectBaseHatchSpecies, constrainedEggPools } from './egg-pools.js'
import { hatchGuaranteeRule, planHatchGuarantee, recordHatchGuarantee } from './hatch-guarantees.js'
import { createPets, petGrade, initialPetLock } from './pets.js'
import { finalizeFlashBirthGenes } from './pet-flash-birth-genes.js'
import {
    sealHatchAptitude,
    applyHatchAptitude,
    hatchAptitudeBirth,
    readAcceptedHatchAptitude,
} from './hatch-aptitude.js'
import { hatchAptitudeEnabled } from './hatch-aptitude-rule.js'
import { hatchSeconds } from './hatching-time.js'
import { activeHatchSpeedMultiplier } from './world-collection-multiplier-settings.js'
import { removePetEggs } from './eggs.js'
import { observePermanentPetAcquisition, PetAcquisitionSource } from './pet-acquisition-context.js'
export function hatchBuilding(state, guid) {
    const b = state.home?.builds.find((b) => b.guid === guid)
    ensure(b, 'An owned hatch building is required', ErrorCode.HomeNoBuild)
    ensure(b.build_type === 12, 'Building is not an incubator', ErrorCode.BuildTypeNotMatch)
    ensure([1, 4].includes(b.status), 'Hatch building is unavailable', ErrorCode.HomeBuildInvalidStatus)
    return b
}
export function startHatch(c, buildGuid, eggGuid) {
    const b = hatchBuilding(c.state, buildGuid)
    const egg = (c.state.petEggs || []).find((e) => e.guid === eggGuid)
    ensure(egg, 'Pet egg not owned', ErrorCode.EggNotExist)
    ensure(!egg.lock_state, 'Pet egg is locked', ErrorCode.EggIsLock)
    ensure(!egg.hatch_state && !egg.hatch_build_guid, 'Pet egg is already assigned', ErrorCode.EggInHatch)
    const probability = !!hatchEffects(c.tables, egg).probabilities?.length,
        generation = hatchGenerationVersion(c.state, eggGuid, true, probability),
        plan = validateHatchEffects(c.tables, egg, c.state.eggHatchConstraints?.[eggGuid], {
            baseEnabled: generation >= 2,
            probabilityEnabled: generation === 3,
        })
    const config = c.tables.find('pet_egg', egg.configid),
        station = c.tables.find('home_building_production', b.build_id)
    ensure(config, 'Missing egg configuration', ErrorCode.EggConfNotExist)
    ensure(station, 'Missing hatch station configuration', ErrorCode.BuildProductConfNotFound)
    ensure(Number.isInteger(config.eggTime) && config.eggTime > 0, 'Invalid incubation duration', ErrorCode.GameConfig)
    const seconds = hatchSeconds(c.tables, c.state, b, config)
    const home = c.state.home
    home.productionJobs ??= {}
    const jobs = home.productionJobs[b.guid] || []
    ensure(
        Number.isSafeInteger(station.productionQueueNum) && station.productionQueueNum > 0 && Array.isArray(jobs),
        'Invalid hatch queue configuration or saved queue',
        ErrorCode.GameConfig,
    )
    ensure(jobs.length < station.productionQueueNum, 'Hatch queue is full', ErrorCode.ProductQueueFull)
    ensure(
        jobs.every((j) => j.kind === 'hatch'),
        'Station has a different production queue',
        ErrorCode.GameConfig,
    )
    c.state.eggOutcomes ??= {}
    if (!c.state.eggOutcomes[eggGuid])
        c.state.eggOutcomes[eggGuid] = selectBaseHatchSpecies(
            c.tables,
            egg.configid,
            c.randomInt,
            c.state.eggHatchConstraints?.[eggGuid],
        )
    const seed = retainHatchSeed(c, eggGuid, undefined, probability)
    sealHatchAffixProbability(c, egg, plan, seed)
    sealHatchAptitude(c, egg, plan.aptitudes, seed)
    const start = Math.max(c.now, ...jobs.map((j) => j.start + j.seconds)),
        guid = home.nextProductGuid || 1
    ensure(start + seconds <= 0xffffffff && guid <= 0xffffffff, 'Hatch identity/timestamp exhausted')
    const card = reserveHatchCard(c, egg, b.guid, guid, seed)
    const settings = petGeneration.get()
    home.nextProductGuid = guid + 1
    jobs.push({
        kind: 'hatch',
        hatchSpeedMultiplier: activeHatchSpeedMultiplier(),
        ...(settings.hatch ? { pet_generation: structuredClone(settings) } : {}),
        hatchConfigId: egg.configid,
        ...(hatchAptitudeEnabled() ? { aptitude_version: 1 } : {}),
        hatch_card_version: card.version,
        hatch_card: card,
        eggGuid,
        petId: c.state.eggOutcomes[eggGuid],
        guid,
        productId: config.product,
        count: 1,
        claimed: 0,
        start,
        seconds,
        costs: [],
        rewards: [],
        reportedDone: 0,
    })
    home.productionJobs[b.guid] = jobs
    egg.hatch_build_guid = b.guid
    c.state.eggRevision = (c.state.eggRevision || 0) + 1
}
export function claimHatch(c, job) {
    ensure(
        job.workEpoch !== undefined ? job.workCompleted === 1 : c.now >= job.start + job.seconds,
        'Egg has not finished hatching',
        ErrorCode.HatchNotFinish,
    )
    const egg = (c.state.petEggs || []).find((e) => e.guid === job.eggGuid)
    ensure(egg && egg.hatch_build_guid, 'Hatch egg missing', ErrorCode.EggNotExist)
    const builderRuleId = c.tables.find('pet_egg', egg.configid)?.petBuilderRuleId
    ensure(c.tables.find('pet_builder_rule', builderRuleId), 'Missing egg pet builder', ErrorCode.GameConfig)
    const generation = hatchGenerationVersion(c.state, job.eggGuid),
        rawPlan = validateHatchEffects(c.tables, egg, c.state.eggHatchConstraints?.[job.eggGuid], {
            baseEnabled: generation >= 2,
            probabilityEnabled: generation === 3,
        }),
        seed = hatchSeed(c, job.eggGuid, job),
        plan = resolvedHatchAffixProbability(c.state, egg, rawPlan, seed),
        rng = hatchRandom(seed),
        guarantee = planHatchGuarantee(
            c.state,
            hatchGuaranteeRule(
                c.tables,
                constrainedEggPools(c.tables, egg.configid, c.state.eggHatchConstraints?.[job.eggGuid]),
            ),
            job.petId,
            hatchRandom(seed + ':guarantee'),
        ),
        petId = guarantee?.pet_id ?? job.petId
    ensure(
        job.aptitude_version === undefined || job.aptitude_version === 1,
        'Accepted hatch aptitude initialization model is not implemented',
        ErrorCode.FunctionClosed,
    )
    readAcceptedHatchAptitude(c, egg, plan.aptitudes, seed)
    let pets
    try {
        pets = createPets(c.tables, c.state, petId, 1, builderRuleId, rng, {
            aptitudeRange: job.aptitude_version === 1,
            talentRng: hatchRandom(seed + ':home-talent'),
            hobbyRng: hatchRandom(seed + ':hobby'),
        })
    } catch (error) {
        ensure(error.code !== ErrorCode.BagPetFullForAdd, error.message, ErrorCode.BagPetFullForHatch)
        throw error
    }
    const [pet] = pets
    const settings = job.pet_generation ? checkedGeneration(job.pet_generation) : null
    const aptitude = applyHatchAptitude(c, egg, plan.aptitudes, seed, pet, builderRuleId)
    if (aptitude?.triggered) {
        const triggered = new Set([...plan.triggered, aptitude.affix_id])
        plan.triggered = egg.egg_affix.filter((id) => triggered.has(id))
    }
    let appearance
    if (settings) {
        Object.assign(pet, rollPetAppearance(c.tables, petId, settings, hatchRandom(seed + ':gm-appearance')))
        appearance = {
            generation_revision: settings.revision,
            weights: settings.weights,
            final_special: pet.special,
            color: pet.color,
            colorful: pet.colorful,
        }
    } else appearance = applyHatchEffects(c.tables, pet, plan, rng)
    const cardAppearance = settleHatchCardAppearance(c, job, pet, egg.hatch_build_guid)
    pet.is_lock = initialPetLock(c.tables, pet)
    // Isolate this new draw from the sealed appearance/aptitude stream.
    const flashGenes = settings
        ? tuneNewPet(c.tables, pet, settings, builderRuleId, undefined, hatchRandom(seed + ':gm-quality'))
        : finalizeFlashBirthGenes(c.tables, pet, { rng: hatchRandom(seed + ':flash-birth-genes-v1') })
    if (flashGenes?.changed || aptitude?.triggered) pet.grade = petGrade(c.tables, pet)
    const card = completeHatchCard(c.state, job, pet, egg.hatch_build_guid, cardAppearance)
    recordHatchReceipt(c.state, {
        buildGuid: egg.hatch_build_guid,
        eggGuid: job.eggGuid,
        productGuid: job.guid,
        petGuid: pet.guid,
        petId,
        ...(guarantee ? { guarantee } : {}),
        triggered: [...plan.triggered],
        generation_version: generation,
        ...(plan.probabilityAudit ? { affix_probability: plan.probabilityAudit } : {}),
        ...(card ? { hatch_card: card } : {}),
        ...(appearance ? { appearance } : {}),
        ...(flashGenes ? { flash_genes: flashGenes } : {}),
        ...(aptitude ? { aptitude_affix: aptitude } : {}),
        ...(job.aptitude_version === 1 ? { aptitude_birth: hatchAptitudeBirth(c, pet, builderRuleId) } : {}),
    })
    recordHatchGuarantee(c.state, guarantee)
    job.petId = petId
    removePetEggs(c.state, new Set([job.eggGuid]))
    job.claimed = 1
    observePermanentPetAcquisition(c.state, pet, PetAcquisitionSource.Hatch)
    return { itemtype: 5, itemid: job.petId, itemnum: 1, guid: pet.guid }
}
export function cancelHatch(c, job) {
    const egg = (c.state.petEggs || []).find((e) => e.guid === job.eggGuid)
    ensure(egg, 'Hatch egg missing', ErrorCode.EggNotExist)
    retainHatchSeed(c, job.eggGuid, job)
    completeHatchCard(c.state, job, undefined, egg.hatch_build_guid)
    egg.hatch_state = 0
    egg.hatch_build_guid = 0
    c.state.eggRevision = (c.state.eggRevision || 0) + 1
}
