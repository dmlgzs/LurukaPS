import acquisition from '../../configs/pet-acquisition-policy.json' with { type: 'json' }
import { markAchievementSource } from '../dirty-rows.js'
import { inactiveRandomHabitatGroup } from '../world-random-habitats.js'
import { petGeneration } from '../pet-generation-settings.js'
import { wildAppearance, tuneNewPet } from '../pet-generation.js'
import {
    recordWorldEnemyRetirement,
    inactiveWorldEnemyRespawnGroup,
    worldEnemyRespawnSource,
} from '../world-enemy-respawn-state.js'
import { settleWorldEnemyCapture, presentWorldEnemyCapture } from '../world-enemy-rewards.js'
import { publishWorldEnemyFinish } from '../world-enemy-finish.js'
import { rewardSource } from '../reward-source.js'
import { recordNoviceCounter } from '../novice-counters.js'
import { recordCaptureProbability } from '../capture-probability-progress.js'
import { notifyConditionAchievements } from '../achievements.js'
import { ErrorCode } from '../error-codes.js'
import { recordActiveProgress } from '../daily-active.js'
import { ensure } from './common.js'
import { enemyDefinition } from '../enemy-state.js'
import { wildSlotAppearance } from '../world-enemy-appearance.js'
import { createPetFromSpecimen, customizedPetData, customizedPetRewardDefinition, petData, petGrade } from '../pets.js'
import { addItems, spend } from '../inventory.js'
import { finishCapturedEnemy, retireCapturedEnemy } from './world-combat.js'
import { catchCardDefinition, catchCardRecoveryRate, petCatchOutcome } from '../pet-catch-policy.js'
import { captureSpawnScope, currentCaptureResult, sameCaptureSpawnScope } from '../pet-capture-scope.js'
import { combatState } from '../combat-state.js'
import { worldEnemySourceAvailable } from '../world-object-aoi.js'
import { recordCaptureTalent } from '../capture-talent-progress.js'
import { observePermanentPetAcquisition, PetAcquisitionSource } from '../pet-acquisition-context.js'
import { randomBytes } from 'node:crypto'
import { hasSpecialPetCardAppearance, planPetCardAppearance, applyPetCardAppearance } from '../hatch-card-appearance.js'
import catchPolicy from '../../configs/pet-catch-policy.json' with { type: 'json' }
import {
    catchAttemptSnapshot,
    recordCatchAttempt,
    hasCurrentCatchAttempt,
    scanCatchAttempts,
} from '../pet-catch-history.js'
import { worldDifficultyCatalogue, selectedWorldDifficulty } from '../world-difficulty-catalogue.js'
import { birthGenePoolIds, compatibleBirthGenes } from '../pet-birth-genes.js'
import { finalizeFlashBirthGenes, isFlashBirth } from '../pet-flash-birth-genes.js'

// A disconnected client cannot finish its thrown-card animation. Restore any
// unconsumed reservations before sending the next login inventory snapshot.
export function refundPendingCatchCards(state) {
    let refunded = false
    for (const card of Object.values(state.petCatchCards ?? {}))
        if (card.state === 'reserved') {
            addItems(state, [{ itemid: card.item_id, itemnum: 1 }])
            card.state = 'refunded'
            refunded = true
        }
    return refunded
}
function reserveKey(state) {
    state.petCatchCards ??= {}
    let key = state.nextCatchKey || 1
    while (state.petCatchCards[key]) {
        key++
        ensure(key <= 0xffffffff, 'Catch key space exhausted')
    }
    ensure(key <= 0xffffffff, 'Catch key space exhausted')
    state.nextCatchKey = key + 1
    return key
}

// Keep only in-flight keys in the committed session projection. A new
// allocation always advances nextCatchKey. A cold or out-of-date projection
// can be rebuilt from the actual receipts, without changing any balance.
const reservationIndex = 'capture.pending'
function pendingKeys(c) {
    const saved = c.readProjection?.(reservationIndex)
    if (saved && saved.next === c.state.nextCatchKey) return saved.keys
    const keys = []
    const cards = c.state.petCatchCards
    if (cards) for (const key in cards) if (cards[key].state === 'reserved') keys.push(Number(key))
    return keys
}
function closeReservation(c, key) {
    const saved = c.readProjection?.(reservationIndex)
    if (saved && saved.next === c.state.nextCatchKey)
        c.stageProjection?.(reservationIndex, { next: saved.next, keys: saved.keys.filter((k) => k !== key) })
}

function target(c, value, preview = false, probabilityQuery = false) {
    const id = String(value ?? '0')
    ensure(
        /^\d+$/.test(id) && BigInt(id) > 0n && BigInt(id) <= 0xffffffffffffffffn,
        'Invalid catch target',
        probabilityQuery ? ErrorCode.CatchParamErr : ErrorCode.InvalidArgument,
    )
    if (inactiveRandomHabitatGroup(c.tables, c.state, id) || inactiveWorldEnemyRespawnGroup(c.tables, c.state, id)) {
        if (preview) return null
        ensure(false, 'Catch target has no current habitat incarnation', ErrorCode.CannotCatch)
    }
    const enemy = enemyDefinition(c.tables, c.state, id)
    ensure(
        enemy,
        `Target is not a catchable pet in the current map (map=${c.state.world.map_id}, target=${id})`,
        probabilityQuery ? ErrorCode.InvalidTarget : ErrorCode.InvalidArgument,
    )
    const captured = currentCaptureResult(c.state, id)
    if (preview && captured) return null
    if (!captured && !worldEnemySourceAvailable(c, id, enemy, { allowReleased: !preview })) {
        if (preview) return null
        ensure(false, 'Catch target is not currently available', ErrorCode.CannotCatch)
    }
    const config = c.tables.find('enemy', enemy.config_id),
        pack = c.tables.find('enemy_pack', enemy.pack_id),
        petId = config?.petId
    if (probabilityQuery) ensure(config && pack, 'Missing catch target configuration', ErrorCode.GameConfig)
    // Aiming is an information probe, not permission to consume a catch card.
    // Known noncatchable monsters (including puzzle/challenge variants) have
    // no preview rows. Unknown entities and malformed pet configuration still fail.
    if (
        preview &&
        (pack?.uncatchableType === 1 ||
            petId === 0 ||
            (config?.petId_id === 0 && !(Number.isSafeInteger(petId) && petId > 0)))
    )
        return null
    ensure(pack?.uncatchableType !== 1, 'Pet cannot be caught', ErrorCode.CannotCatch)
    // Current TDEnemy.GetBasePetId060238fd dereferences pet_customized only
    // for category30. Its source ID is not the owned pet's base config ID.
    const customizedId = config?.petCategory === 30 ? petId : 0,
        basePetId = customizedId ? customizedPetRewardDefinition(c.tables, customizedId).config.petId : petId
    ensure(
        basePetId && c.tables.find('pet', basePetId) && c.tables.find('template_value', basePetId),
        'Target is not a catchable pet',
        ErrorCode.GameConfig,
    )
    return { id, enemy, petId: basePetId, customizedId }
}
function catchSpecimen(c, { id, enemy, petId, customizedId }, scoped = false) {
    c.state.petCatchPreviews ??= {}
    let specimen = c.state.petCatchPreviews[id]
    const spawn = scoped ? captureSpawnScope(c.state, id) : undefined
    if (
        !specimen?.profile ||
        specimen.config_id !== petId ||
        specimen.map_id !== c.state.world.map_id ||
        specimen.enemy_id !== enemy.config_id ||
        specimen.customized_id !== customizedId ||
        (scoped && !sameCaptureSpawnScope(specimen.capture_scope, spawn)) ||
        specimen.gene_source?.version !== 1 ||
        (isFlashBirth(specimen?.profile) && specimen.gene_source?.flash_guarantee?.version !== 1)
    ) {
        const customized = customizedId ? customizedPetRewardDefinition(c.tables, customizedId).config : null,
            difficulty = selectedWorldDifficulty(c.tables, c.state),
            row = worldDifficultyCatalogue(c.tables).maps.get(c.state.world.map_id)?.get(difficulty),
            wildBuilder = !customized && row ? acquisition.wildBuilders[row.difficultLv - 1] : undefined,
            ruleId =
                wildBuilder ||
                customized?.builderRule ||
                Number(c.tables.get('game').find((row) => row.title === 'PET_WILD_DNA_POOL')?.value),
            rule = c.tables.find('pet_builder_rule', ruleId)
        ensure(rule, 'Wild birth gene builder is unavailable', ErrorCode.GeneConfIsNull)
        const poolIds = birthGenePoolIds(row?.dnaPoolList || rule.petDnaPoolId),
            geneContext = { geneRuleId: ruleId, genePools: poolIds },
            fresh = customizedId
                ? customizedPetData(c.tables, customizedId, '0', 0, geneContext)
                : petData(c.tables, petId, '0', 0, wildBuilder, undefined, {
                      ...geneContext,
                      aptitudeRange: !!wildBuilder,
                      wildCatchLabor: true,
                  })
        let rolled = fresh
        const sameSource =
            specimen?.config_id === petId &&
            specimen?.map_id === c.state.world.map_id &&
            specimen?.enemy_id === enemy.config_id &&
            specimen?.customized_id === customizedId &&
            (!scoped || sameCaptureSpawnScope(specimen.capture_scope, spawn))
        // The world actor supplies a normal catch's birth level. A retained
        // profile (including its published grade) wins over a new roll.
        if (!customizedId && !(sameSource && specimen?.profile)) {
            const levels = c.tables.get('pet_level'),
                level = Math.min(enemy.level, Math.max(...levels.map((row) => row.lv)))
            ensure(
                Number.isSafeInteger(enemy.level) &&
                    enemy.level > 0 &&
                    levels.some((row) => row.lv === level) &&
                    c.tables.find('template_value', 5001000 + level),
                'Invalid wild catch level or growth configuration',
                ErrorCode.GameConfig,
            )
            if (rolled.lv !== level) {
                // Refund only EXP gained after capture, not the wild levels.
                rolled.lv = rolled.base_lv = level
                rolled.grade = petGrade(c.tables, rolled)
            }
        }
        // Upgrade only uncaught legacy previews. Keep all their other already
        // published attributes; owned pets and paid result receipts are untouched.
        if (sameSource && specimen.profile) {
            rolled = {
                ...structuredClone(specimen.profile),
                gene_infos: fresh.gene_infos,
                gene_state: Math.ceil(fresh.gene_infos.length / 2),
            }
            if (
                !customizedId &&
                compatibleBirthGenes(
                    c.tables,
                    c.tables.find('pet', petId),
                    specimen.profile.gene_infos,
                    ruleId,
                    poolIds,
                )
            )
                rolled.gene_infos = structuredClone(specimen.profile.gene_infos)
            rolled.gene_state = Math.max(rolled.gene_state, specimen.profile.gene_state ?? 0)
            rolled.grade = petGrade(c.tables, rolled)
        }
        // Retain the attributes already published by the earlier normal-pet
        // preview schema. Its invisible fields were never sealed; generate
        // those once and recompute grade from the retained actual attributes.
        if (
            !customizedId &&
            (!scoped || sameCaptureSpawnScope(specimen?.capture_scope, spawn)) &&
            specimen?.config_id === petId &&
            !specimen.profile &&
            Array.isArray(specimen.gene_infos) &&
            Array.isArray(specimen.comprehension)
        ) {
            if (compatibleBirthGenes(c.tables, c.tables.find('pet', petId), specimen.gene_infos, ruleId, poolIds))
                rolled.gene_infos = structuredClone(specimen.gene_infos)
            rolled.comprehension = structuredClone(specimen.comprehension)
            rolled.gene_state = Math.ceil(rolled.gene_infos.length / 2)
            rolled.grade = petGrade(c.tables, rolled)
        }
        if (!customizedId && !sameSource && BigInt(id) >> 56n === 3n) {
            const appearance = wildSlotAppearance(c.tables, c.state, enemy, petId)
            if (appearance) Object.assign(rolled, appearance)
        }
        const generation = petGeneration.get()
        const tuned = generation.wild && !customizedId && !sameSource
        let flashGenes
        if (tuned) {
            Object.assign(rolled, wildAppearance(c.tables, c.state, id, petId, generation))
            flashGenes = tuneNewPet(c.tables, rolled, generation, ruleId, poolIds)
        } else {
            flashGenes = finalizeFlashBirthGenes(c.tables, rolled, { fixed: customized?.dnaType === 1 })
            if (flashGenes?.changed) rolled.grade = petGrade(c.tables, rolled)
        }
        specimen = {
            ...(tuned ? { generation_revision: generation.revision } : {}),
            config_id: petId,
            customized_id: customizedId,
            map_id: c.state.world.map_id,
            enemy_id: enemy.config_id,
            profile: rolled,
            gene_source: {
                version: 1,
                rule_id: ruleId,
                pool_ids: poolIds,
                map_id: c.state.world.map_id,
                difficulty,
                ...(flashGenes ? { flash_guarantee: flashGenes } : {}),
            },
            ...(scoped ? { capture_scope: spawn } : {}),
            grade: rolled.grade,
            gene_infos: rolled.gene_infos,
            comprehension: rolled.comprehension,
        }
        c.state.petCatchPreviews[id] = specimen
        const keys = Object.keys(c.state.petCatchPreviews)
        if (keys.length > 128) delete c.state.petCatchPreviews[keys[0]]
    }
    return specimen
}
function info(c, resolved, len = 0, history = false) {
    const specimen = catchSpecimen(c, resolved, history)
    return {
        uuid: resolved.id,
        grade: specimen.grade,
        gene_size: specimen.gene_infos.length,
        gene_infos: specimen.gene_infos,
        rank: 1,
        catch_pet_times: history ? catchAttemptSnapshot(c, resolved.id) : [],
        pet_len_id: len,
        comprehension: specimen.comprehension,
    }
}
// Only a fresh 10714 reaches here. Reuse the spent card receipt for
// idempotence and do not count the returned unit as a new acquisition.
function recoverSpentCard(c, card) {
    const rate = catchCardRecoveryRate(c.tables, c.state, card.item_id)
    if (!rate) return
    const roll = c.randomInt(10000)
    ensure(
        Number.isInteger(roll) && roll >= 0 && roll < 10000,
        'Invalid catch card recovery draw',
        ErrorCode.GameConfig,
    )
    if (roll >= rate) return
    const item = { itemtype: 3, itemid: card.item_id, itemnum: 1 }
    addItems(c.state, [item])
    card.result.recycled = true
    return item
}

export function registerPetCatch(on, policy = catchPolicy) {
    on('KiboCatchProbability', (c, r) => {
        const definition = catchCardDefinition(c.tables, r.cardId)
        const resolved = target(c, r.objId, true, true)
        // Aiming queries do not reserve a card, roll a specimen or mutate a pet.
        return {
            cardId: r.cardId,
            objId: String(r.objId),
            probability: resolved
                ? petCatchOutcome(policy, { c, target: resolved, card: definition.config }).probability
                : 0,
        }
    })
    on('GetCatchPetInfo', (c, r) => {
        const ids = r.tar_id ?? []
        ensure(ids.length > 0 && ids.length <= 64, 'Invalid catch target list')
        ensure(Number.isInteger(r.day_weather) && r.day_weather >= 0 && r.day_weather <= 100, 'Invalid catch weather')
        const current = policy.strategy === 'current-client'
        const scan = current && r.reason === 1 && !r.pet_len_id
        if (c.readWildScan && !scan) return null
        let needsRuntime = current
        const rows = []
        for (const id of new Set(ids)) {
            const resolved = target(c, id, true)
            // RealTimePetCatchInstance sends GCPIR_SCAN for all nearby wild
            // targets. No lens means no specimen, even on a repeated scan.
            if (scan && !resolved?.customizedId && BigInt(id) >> 56n === 3n) {
                const uuid = String(id),
                    times = scanCatchAttempts(c, uuid, !!resolved)
                if (times) rows.push({ uuid, catch_pet_times: times })
                continue
            }
            if (!resolved) continue
            // A mixed batch must still seal its detailed rows atomically.
            // No mutation or notification may precede this fallback.
            if (c.readWildScan) return null
            if (needsRuntime) {
                combatState(c.state, c.now)
                needsRuntime = false
            }
            rows.push(info(c, resolved, r.pet_len_id ?? 0, current))
        }
        if (c.readWildScan) return { pets: rows, reason: r.reason }
        c.pushBefore('CSProtoSyncCatchPetInfo', { pets: rows, reason: r.reason ?? 0 })
        return {}
    })
    on('CatchPet', (c, r) => {
        const id = String(r.tar_id ?? '0'),
            card = c.state.petCatchCards?.[r.catch_key]
        const definition = catchCardDefinition(c.tables, r.item_id)
        if (card?.state === 'used' || card?.state === 'failed') {
            ensure(
                card.target_id === id && card.item_id === r.item_id,
                'Catch card replay target differs',
                ErrorCode.CatchParamErr,
            )
            const success = card.state === 'used',
                guid = success ? (card.result_guid ?? c.state.petCaptureResults?.[id]?.guid) : '0'
            ensure(
                guid &&
                    (card.result === undefined
                        ? success
                        : card.result.success === success && Number.isFinite(card.result.randRate)),
                'Catch result receipt is unavailable',
                ErrorCode.GameConfig,
            )
            return { tar_id: id, success, guid, rand_rate: card.result?.randRate ?? 1, rewards: { rewards: [] } }
        }
        const resolved = target(c, r.tar_id),
            { petId, enemy } = resolved
        const past = currentCaptureResult(c.state, id)
        if (past) {
            ensure(past.item_id === r.item_id, 'Catch card mismatch')
            return {
                tar_id: id,
                success: true,
                guid: past.guid,
                rand_rate: past.rand_rate ?? 1,
                rewards: { rewards: [] },
            }
        }
        ensure(card?.state === 'reserved' && card.item_id === r.item_id, 'Catch card reservation unavailable')
        if (r.position)
            ensure(
                ['x', 'y', 'z'].every(
                    (axis) => Number.isFinite(r.position[axis]) && Math.abs(r.position[axis]) < 1000000,
                ),
                'Invalid catch position',
            )
        const outcome = petCatchOutcome(policy, { c, target: resolved, card: definition.config, settle: true })
        closeReservation(c, r.catch_key)
        if (policy.strategy === 'current-client') recordCatchAttempt(c, id, definition.config.type, r.catch_key)
        card.target_id = id
        card.result = {
            success: outcome.success,
            randRate: outcome.randRate,
            probability: outcome.probability,
            ...(outcome.roll !== undefined ? { roll: outcome.roll } : {}),
        }
        const recovered = recoverSpentCard(c, card)
        if (!outcome.success) {
            card.state = 'failed'
            if (recordCaptureProbability(c, r.catch_key)) notifyConditionAchievements(c, 'capture-probability')
            return {
                tar_id: id,
                success: false,
                guid: '0',
                rand_rate: outcome.randRate,
                rewards: { rewards: recovered ? [recovered] : [] },
            }
        }
        const specimen = catchSpecimen(c, resolved, policy.strategy === 'current-client')
        const profile = structuredClone(specimen.profile)
        if (hasSpecialPetCardAppearance(definition.config)) {
            // Preview profiles may omit zero-valued proto appearance fields;
            // null/invalid values are still rejected by the shared validator.
            for (const field of ['color', 'colorful', 'special']) if (profile[field] === undefined) profile[field] = 0
            // New throws retain their independent seed at reservation. An old
            // in-flight reservation can first seal it in this same transaction;
            // login still refunds every unconsumed reservation as before.
            card.appearance_seed ??= randomBytes(16).toString('hex')
            const plan = planPetCardAppearance(c.tables, definition, [petId], card.appearance_seed)
            card.appearance_result = applyPetCardAppearance(c.tables, profile, plan, specimen.generation_revision)
            card.appearance_source = plan.source
        }
        const pet = createPetFromSpecimen(c.tables, c.state, profile)
        // Keep the actually paid card as this instance's capture origin. The
        // current PetData/duel card view reads PetbaseInfo.catch_item directly.
        pet.catch_item = card.item_id
        // The source enemy can differ for two captures of the same species.
        // Freeze its class and this specimen's birth level before training.
        pet.original_type = c.tables.find('enemy', enemy.config_id).enemyType
        pet.suppress_lv = pet.base_lv ?? pet.lv
        if (c.state.petCatchPreviews) delete c.state.petCatchPreviews[id]
        card.state = 'used'
        card.target_id = id
        card.result_guid = pet.guid
        if (recordCaptureProbability(c, r.catch_key)) notifyConditionAchievements(c, 'capture-probability')
        recordNoviceCounter(c.state, 'captures', 1)
        if ([1, 2].includes(pet.original_type)) recordActiveProgress(c.tables, c.state, 15014, 1, c.now)
        c.state.petCaptureResults ??= {}
        const previous = c.state.petCaptureResults[id]
        if (previous) {
            // Keep historical catches in a non-actor namespace. Existing
            // value-based lifetime counters/catalogs retain every real success.
            c.state.petCaptureResults['history:' + previous.guid] = { ...previous, target_id: id }
            for (const oldCard of Object.values(c.state.petCatchCards ?? {}))
                if (
                    oldCard.state === 'used' &&
                    oldCard.target_id === id &&
                    oldCard.item_id === previous.item_id &&
                    !oldCard.result_guid
                )
                    oldCard.result_guid = previous.guid
        }
        markAchievementSource(c.state, 'capture-family')
        markAchievementSource(c.state, 'capture-specific')
        markAchievementSource(c.state, 'capture-card-event')
        markAchievementSource(c.state, 'state-counter')
        c.state.petCaptureResults[id] = {
            guid: pet.guid,
            item_id: r.item_id,
            pet_id: petId,
            map_id: c.state.world.map_id,
            time: c.now,
            rand_rate: outcome.randRate,
            capture_scope: captureSpawnScope(c.state, id),
        }
        recordCaptureTalent(c, pet, id)
        const groupRetired = recordWorldEnemyRetirement(
            c.tables,
            c.state,
            { ...enemy, uuid: id, hp: 0, alive_state: 1, captured: true },
            c.now,
        )
        retireCapturedEnemy(c, id, enemy, groupRetired)
        c.rebornDoors?.settle(c)
        settleWorldEnemyCapture(c, id)
        observePermanentPetAcquisition(c.state, pet, PetAcquisitionSource.StarSoul)
        // This response only starts the client's catch animation. The actor is
        // removed by the 10009 that answers CatchPetPlayOver.
        const item = { itemtype: 5, itemid: petId, itemnum: 1 }
        const rewards = [{ ...item, guid: pet.guid, display_items: [item] }]
        if (recovered) rewards.push(recovered)
        return {
            tar_id: id,
            success: outcome.success,
            guid: pet.guid,
            rand_rate: outcome.randRate,
            rewards: { rewards, src: rewardSource(c.tables, 'capturePet') },
        }
    })
    on('CatchPetCard', (c, r) => {
        if (r.is_create) {
            const definition = catchCardDefinition(c.tables, r.item_id)
            const param = String(r.client_param ?? '0')
            const pending = pendingKeys(c)
            if (param !== '0')
                for (const key of pending) {
                    const previous = c.state.petCatchCards?.[key]
                    if (previous?.state !== 'reserved' || previous.client_param !== param) continue
                    ensure(previous.item_id === r.item_id, 'Catch card request mismatch')
                    return { catch_key: key, item_id: r.item_id, is_create: true, client_param: param }
                }
            spend(c.state, new Map([[r.item_id, 1]]), 0, c.now)
            const key = reserveKey(c.state)
            c.state.petCatchCards[key] = {
                item_id: r.item_id,
                client_param: param,
                state: 'reserved',
                created_at: c.now,
                ...(hasSpecialPetCardAppearance(definition.config)
                    ? { appearance_seed: randomBytes(16).toString('hex') }
                    : {}),
            }
            c.stageProjection?.(reservationIndex, { next: c.state.nextCatchKey, keys: [...pending, key] })
            return { catch_key: key, item_id: r.item_id, is_create: true, client_param: param }
        }
        ensure(Number.isInteger(r.catch_key) && r.catch_key > 0, 'Missing catch key')
        const card = c.state.petCatchCards?.[r.catch_key]
        ensure(card, 'Unknown catch key')
        ensure(!r.item_id || r.item_id === card.item_id, 'Catch card mismatch')
        // SendBackCatchCard's callback shows a refund for every positive
        // item_id. A late cancellation must not announce another card.
        const itemId = card.state === 'reserved' ? card.item_id : 0
        if (itemId) {
            addItems(c.state, [{ itemid: itemId, itemnum: 1 }])
            card.state = 'refunded'
            closeReservation(c, r.catch_key)
        }
        return { catch_key: r.catch_key, item_id: itemId, is_create: false, client_param: card.client_param }
    })
    on('CatchPetPlayOver', (c, r) => {
        const id = String(r.tar_id ?? '0')
        ensure(c.state.petCaptureResults?.[id] || hasCurrentCatchAttempt(c, id), 'Catch target has no result')
        if (finishCapturedEnemy(c, id)) {
            presentWorldEnemyCapture(c, id)
            if (BigInt(id) >> 56n === 3n) {
                const source = worldEnemyRespawnSource(
                    c.tables,
                    c.state,
                    c.state.world.map_id,
                    Number(BigInt(id) & 0xffffffffn),
                )
                if (source) publishWorldEnemyFinish(c, source, id, true)
            }
        }
        return { tar_id: id }
    })
}
