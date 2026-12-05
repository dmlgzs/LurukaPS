import { specialMissRule, specialMissValue } from './special-miss-progress.js'
import { captureTalentProgressRule, captureTalentProgressValue } from './capture-talent-progress.js'
import { canteenFoodAdditionRule, canteenFoodAdditionValue } from './canteen-food-additions.js'
import { journeyAstraxiomLevelRule, journeyAstraxiomLevelValue } from './journey-astraxiom-level.js'
import { materialClearRule, materialClearValue } from './material-clear-progress.js'
import { enemyBreakRule, enemyBreakValue } from './enemy-break-progress.js'
import { worldPointCompletionRule, worldPointCompletionValue } from './world-point-completion-progress.js'
import { petPuzzleProgressRule, petPuzzleProgressValue } from './pet-puzzle-progress.js'
import { petGeneProgressRule, petGeneProgressValue } from './pet-gene-progress.js'
import { petLaborScoreRule, petLaborScoreValue } from './pet-labor-score-progress.js'
import {
    compilePlayableCompletionConjunction,
    playableCompletionConjunctionCounts,
    playableStarRule,
    playableStarValue,
    scenePlayableCompletionRule,
    scenePlayableCompletionValue,
} from './playable-completion-progress.js'
import { ErrorCode } from './error-codes.js'
import { ornamentProgressRule, ornamentProgressValue } from './ornament-progress.js'
import {
    worldBossKillRule,
    worldBossKillValue,
    compileWorldBossConjunction,
    worldBossConjunctionCounts,
} from './world-boss-kill-progress.js'
import { ensure } from './handlers/common.js'
import { taskNodeCompleted } from './tasks.js'
import { noviceTaskValue } from './novice-tasks.js'
import { achievementStateRule, achievementStateValue } from './achievement-state-progress.js'
import { savedDifferentEyesRule, savedDifferentEyesValue } from './appearance-save-progress.js'
import { manualFoodRule, manualFoodValue } from './manual-food-progress.js'
import { petStateAchievementRule, petStateAchievementValue } from './pet-state-achievements.js'
import { captureFamilyRule, captureFamilyValue } from './capture-family-progress.js'
import { dormClientRule, dormClientValue } from './dorm-client-progress.js'
import { uiClientRule, uiClientValue } from './ui-client-progress.js'
import { crisisAchievementRule, crisisAchievementValue } from './crisis-clear-progress.js'
import { potentialTrainingProgressRule, potentialTrainingProgressValue } from './potential-training-progress.js'
import { captureCardProgressRule, captureCardProgressValue } from './capture-card-progress.js'
import { npcRosterElementRule, npcRosterElementValue } from './npc-duel-roster-progress.js'
import { npcWeatherProgressRule, npcWeatherProgressValue } from './npc-weather-progress.js'
import { starterFormationRule, starterFormationValue } from './starter-formation-progress.js'
import {
    compileAchievementConditionProgram,
    achievementConditionProgramValue,
} from './achievement-condition-program.js'
import {
    productionProgressRule,
    productionProgressValue,
    productionCategoryRule,
    productionCategoryValue,
    cookingVarietyRule,
    cookingVarietyValue,
} from './production-progress.js'
import { heroRankProgressRule, heroRankProgressValue } from './hero-rank-progress.js'
import { heroCountProgressRule, heroCountProgressValue } from './hero-count-progress.js'
import { fieldReclamationRule, fieldReclamationValue } from './field-reclamation-progress.js'
import { maxPriceSaleRule, maxPriceSaleValue } from './home-max-price-sale-progress.js'
import { petStarSoulProgressRule, petStarSoulProgressValue } from './pet-star-soul-progress.js'
import { entrustStarProgressRule, entrustStarProgressValue } from './entrust-star-progress.js'
import { captureCardStockRule, captureCardStockValue } from './capture-card-stock.js'
import { heroFavorProgressRule, heroFavorProgressValue } from './hero-favor-progress.js'
import { homeOrderProgressRule, homeOrderProgressValue } from './home-order-progress.js'
import { homeCurrencyProgressRule, homeCurrencyProgressValue } from './home-currency-progress.js'
import { farmHarvestProgressRule, farmHarvestProgressValue } from './farm-harvest-progress.js'
import { loginDayProgressRule, loginDayProgressValue } from './login-day-progress.js'
import { parseAchievementExpression } from './achievement-expression.js'
import { compileFirstShopPurchase, firstShopPurchaseValue } from './shop-first-purchase-progress.js'
import { compileShopClearAlternative, shopClearAlternativeValue } from './shop-clear-progress.js'
import { homeShopUnitPriceRule, homeShopUnitPriceValue } from './home-shop-unit-price-progress.js'
import { worldCollectionRestoreRule, worldCollectionRestoreValue } from './world-collection-restore-progress.js'
import { toolCollectionRule, toolCollectionValue } from './tool-collection-progress.js'
import { wildEggProgressRule, wildEggProgressValue } from './wild-eggs.js'
import { sceneFirstVisitRule, sceneFirstVisitValue } from './scene-first-visits.js'
import { compileCultAchievement, cultAchievementValue } from './cult-achievement-progress.js'
import { petAreaAchievementRule, petAreaAchievementValue } from './pet-area-achievements.js'
import { readingAchievementRule, readingAchievementValue } from './reading-achievements.js'

import { forgeProgressRule, forgeProgressValue } from './forge-progress.js'

import { buildingPlacementRule, buildingPlacementValue } from './building-placement-progress.js'

const catalogues = new WeakMap()
function sharedRule(tokens) {
    const [kind, ...p] = tokens
    if (kind === 13002) return p.length === 2
    if ([13006, 13035].includes(kind)) return p.length === 3 && p[0] === 0
    if (kind === 11006) return p.length <= 1
    if (kind === 12014) return p.length === 3 && p[0] === 0 && p[1] === 0
    return false
}

export function achievementCatalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const rows = tables.get('achievement'),
        groups = tables.get('achievement_group')
    const byId = new Map(),
        groupIds = new Set(groups.map((row) => row.id)),
        rules = new Map()
    for (const row of rows) {
        ensure(
            Number.isSafeInteger(row.id) &&
                row.id > 0 &&
                !byId.has(row.id) &&
                groupIds.has(row.groupId) &&
                Number.isSafeInteger(row.param) &&
                row.param > 0 &&
                Number.isSafeInteger(row.achPoint) &&
                row.achPoint >= 0 &&
                typeof row.finishCondition === 'string',
            'Malformed achievement configuration',
            ErrorCode.AchievementConfFail,
        )
        byId.set(row.id, row)
        // Unknown event and compound progress contracts stay unsupported.
        // Only separately verified leaf shapes may use the bounded parser.
        const tokens = /^\d+(#\d+)*$/.test(row.finishCondition) ? row.finishCondition.split('#').map(Number) : null
        const chain = (row.nextAchi_id ?? row.nextAchi ?? 0) !== 0 || row.firstAchi !== row.id
        const kind = tokens?.[0]
        const readingScalar =
            !chain &&
            !!tokens &&
            readingAchievementRule(tables, tokens) &&
            ((kind === 13064 && tokens.at(-1) === row.param) || (kind === 15032 && row.param === 1))
        const conditionProgram =
            !chain && !tokens
                ? compileAchievementConditionProgram(tables, parseAchievementExpression(row.finishCondition), row.param)
                : null
        const bossScalar = !chain && !!tokens && tokens.at(-1) === row.param && worldBossKillRule(tables, tokens)
        const bossCompound =
            !chain && !tokens
                ? compileWorldBossConjunction(tables, parseAchievementExpression(row.finishCondition), row.param)
                : null
        const playableCompound =
            !chain && !tokens
                ? compilePlayableCompletionConjunction(
                      tables,
                      parseAchievementExpression(row.finishCondition),
                      row.param,
                  )
                : null
        const shopPurchaseAlternative =
            !chain && !tokens
                ? compileFirstShopPurchase(tables, parseAchievementExpression(row.finishCondition), row.param)
                : null
        const shopClearAlternative =
            !chain && !tokens
                ? compileShopClearAlternative(tables, parseAchievementExpression(row.finishCondition), row.param)
                : null
        const cultivation = !chain
            ? compileCultAchievement(tables, parseAchievementExpression(row.finishCondition), row.param)
            : null
        const scalarSupported =
            !chain &&
            !!tokens &&
            tokens.every(Number.isSafeInteger) &&
            ((kind === 2007 && tokens.length === 2) ||
                (kind === 12045 && tokens.length === 3) ||
                (kind === 2004 && tokens.length === 2) ||
                sharedRule(tokens) ||
                achievementStateRule(tokens) ||
                (row.param === 1 && savedDifferentEyesRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && manualFoodRule(tables, tokens)) ||
                ((kind === 15076 ? row.param === 1 : tokens.at(-1) === row.param) && dormClientRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && uiClientRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && crisisAchievementRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && potentialTrainingProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && captureCardProgressRule(tables, tokens)) ||
                (row.param === 1 && npcRosterElementRule(tables, tokens)) ||
                (row.param === 1 && npcWeatherProgressRule(tables, tokens)) ||
                starterFormationRule(tables, tokens, row.param) ||
                (tokens.at(-1) === row.param && petStateAchievementRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && captureFamilyRule(tables, tokens)) ||
                (row.param === 1 && petAreaAchievementRule(tables, tokens)) ||
                (row.param === 1 && worldPointCompletionRule(tables, tokens)) ||
                (row.param === 1 && scenePlayableCompletionRule(tables, tokens)) ||
                (row.param === 1 && sceneFirstVisitRule(tables, tokens)) ||
                (row.param === 1 && maxPriceSaleRule(tables, tokens)) ||
                (row.param === tokens[1] && homeShopUnitPriceRule(tables, tokens)) ||
                (row.param === tokens[2] && playableStarRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && loginDayProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && farmHarvestProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && homeOrderProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && homeCurrencyProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && captureCardStockRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && entrustStarProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && heroFavorProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && petStarSoulProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && petGeneProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && petLaborScoreRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && heroRankProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && heroCountProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && fieldReclamationRule(tokens)) ||
                (tokens.at(-1) === row.param && worldCollectionRestoreRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && toolCollectionRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && wildEggProgressRule(tokens)) ||
                (tokens.at(-1) === row.param && petPuzzleProgressRule(tokens)) ||
                (tokens.at(-1) === row.param && productionProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && productionCategoryRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && buildingPlacementRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && cookingVarietyRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && forgeProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && enemyBreakRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && specialMissRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && captureTalentProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && canteenFoodAdditionRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && journeyAstraxiomLevelRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && ornamentProgressRule(tables, tokens)) ||
                (tokens.at(-1) === row.param && materialClearRule(tables, tokens)) ||
                readingScalar ||
                bossScalar)
        const supported =
            scalarSupported ||
            !!conditionProgram ||
            !!bossCompound ||
            !!playableCompound ||
            !!shopPurchaseAlternative ||
            !!shopClearAlternative ||
            !!cultivation
        rules.set(row.id, {
            tokens,
            supported,
            chain,
            readingScalar,
            conditionProgram,
            // Historical catalogue consumers use this source tag. Execution
            // and projection belong exclusively to the generic program.
            readingCompound:
                conditionProgram?.projection === 'all-one-vector' &&
                conditionProgram.leaves.every((leaf) => leaf.tokens[0] === 15032)
                    ? { leaves: conditionProgram.leaves.map((leaf) => leaf.tokens) }
                    : null,
            bossScalar,
            bossCompound,
            playableCompound,
            shopPurchaseAlternative,
            shopClearAlternative,
            cultivation,
        })
    }
    const model = { rows, byId, groups, rules }
    catalogues.set(tables, model)
    return model
}

export function achievementLedger(state) {
    const ledger = (state.achievements ??= { entries: {}, lastAwardPoint: 0 })
    ensure(
        ledger &&
            typeof ledger === 'object' &&
            ledger.entries &&
            !Array.isArray(ledger.entries) &&
            Number.isSafeInteger(ledger.lastAwardPoint) &&
            ledger.lastAwardPoint >= 0,
        'Malformed achievement ledger',
        ErrorCode.GameConfig,
    )
    return ledger
}

function observedValue(tables, model, row, state, completedTasks, facts, now) {
    const rule = model.rules.get(row.id)
    if (!rule.supported) return null
    if (rule.conditionProgram)
        return achievementConditionProgramValue(tables, state, rule.conditionProgram, facts)?.value ?? null
    if (rule.cultivation) return cultAchievementValue(state, rule.cultivation, { tables, now })
    if (rule.tokens?.[0] === 16014) return petAreaAchievementValue(tables, state, rule.tokens, facts)
    if (rule.shopPurchaseAlternative) return firstShopPurchaseValue(state, rule.shopPurchaseAlternative)
    if (rule.shopClearAlternative) return shopClearAlternativeValue(state, rule.shopClearAlternative, now, facts)
    if (rule.tokens?.[0] === 15024) return homeShopUnitPriceValue(tables, state, rule.tokens)
    if (rule.tokens?.[0] === 13106) return worldCollectionRestoreValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 12047) return toolCollectionValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 13008) return wildEggProgressValue(state, rule.tokens)
    if (rule.tokens?.[0] === 15092) return sceneFirstVisitValue(tables, state, rule.tokens)
    if ([12212, 13005, 13036, 15033, 15034, 16018].includes(rule.tokens?.[0]))
        return ornamentProgressValue(tables, state, rule.tokens, facts)
    if (rule.readingScalar) return readingAchievementValue(tables, state, rule.tokens, facts)
    if (rule.bossScalar) return worldBossKillValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 15044) return petGeneProgressValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 15026) return petLaborScoreValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 15030) return playableStarValue(tables, state, rule.tokens, facts)
    if (rule.tokens?.[0] === 15031) return scenePlayableCompletionValue(tables, state, rule.tokens, facts)
    if ([15029, 16038].includes(rule.tokens?.[0])) return worldPointCompletionValue(tables, state, rule.tokens, facts)
    const [kind, ...p] = rule.tokens
    if (kind === 13086) return enemyBreakValue(tables, state, rule.tokens)
    if (kind === 13089) return specialMissValue(tables, state, rule.tokens)
    if (kind === 15040) return captureTalentProgressValue(tables, state, rule.tokens, facts)
    if (kind === 15013) return canteenFoodAdditionValue(tables, state, rule.tokens)
    if (kind === 15039) return manualFoodValue(tables, state, rule.tokens)
    if ([15041, 13093, 16020].includes(kind)) return petStateAchievementValue(tables, state, rule.tokens, facts)
    if (kind === 15043) return captureFamilyValue(tables, state, rule.tokens, facts)
    if ([15075, 15076, 15077].includes(kind)) return dormClientValue(tables, state, rule.tokens)
    if (kind === 15073 || kind === 15080) return uiClientValue(tables, state, rule.tokens)
    if (kind === 15057 || kind === 15058) return crisisAchievementValue(tables, state, rule.tokens, facts)
    if (kind === 16043) return potentialTrainingProgressValue(tables, state, rule.tokens)
    if (kind === 15084) return captureCardProgressValue(tables, state, rule.tokens, facts)
    if (kind === 15060) return npcRosterElementValue(tables, state, rule.tokens)
    if (kind === 15061) return npcWeatherProgressValue(tables, state, rule.tokens)
    if (kind === 15082) return starterFormationValue(tables, state, rule.tokens, facts)
    if (kind === 16042) return journeyAstraxiomLevelValue(tables, state, rule.tokens, facts)
    if (kind === 2007) return completedTasks.has(p[0]) ? 1 : 0
    if (kind === 12045) return taskNodeCompleted(state, p[0], p[1]) ? 1 : 0
    if (kind === 2004) return state.player.basic_info.lv
    if (kind === 15045) return petStarSoulProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12252) return entrustStarProgressValue(tables, state, rule.tokens, facts)
    if (kind === 13007) return heroFavorProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12055) return heroRankProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12036) return heroCountProgressValue(tables, state, rule.tokens, facts)
    if (fieldReclamationRule(rule.tokens)) return fieldReclamationValue(state, rule.tokens, facts)
    if (rule.tokens?.[0] === 15023) return maxPriceSaleValue(tables, state, rule.tokens)
    if (kind === 12048) return petPuzzleProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12018) return productionProgressValue(tables, state, rule.tokens, facts)
    if (kind === 15072) return forgeProgressValue(tables, state, rule.tokens, facts)
    if (kind === 15010) return materialClearValue(tables, state, rule.tokens, facts)
    if (kind === 15021) return productionCategoryValue(tables, state, rule.tokens, facts)
    if (kind === 15020 || kind === 13096) return buildingPlacementValue(tables, state, rule.tokens, facts)
    if (kind === 12210) return cookingVarietyValue(tables, state, rule.tokens, facts)
    if (kind === 15022) return captureCardStockValue(tables, state, rule.tokens, facts)
    if (kind === 15003) return homeOrderProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12029) return homeCurrencyProgressValue(tables, state, rule.tokens, facts)
    if (kind === 12005 || kind === 15090) return farmHarvestProgressValue(tables, state, rule.tokens, facts)
    if (kind === 15048 || kind === 20003) return loginDayProgressValue(tables, state, rule.tokens, facts)
    if (achievementStateRule(rule.tokens)) return achievementStateValue(tables, state, rule.tokens, facts)
    if (savedDifferentEyesRule(tables, rule.tokens)) return savedDifferentEyesValue(tables, state, rule.tokens)
    return noviceTaskValue(tables, state, { finishCondition: row.finishCondition })
}

export function observeAchievements(tables, state, now, selection) {
    ensure(Number.isFinite(now) && now > 0, 'Invalid achievement clock', ErrorCode.GameConfig)
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state),
        changed = []
    const completedTasks = new Set((state.taskRecords ?? []).filter((row) => row.count > 0).map((row) => row.task_id)),
        facts = new Map()
    for (const row of model.rows) {
        if (selection && !selection.has(row.id)) continue
        const saved = ledger.entries[row.id]
        if (saved)
            ensure(
                Number.isInteger(saved.value) &&
                    saved.value >= 0 &&
                    saved.value <= row.param &&
                    Number.isSafeInteger(saved.finishTime) &&
                    saved.finishTime >= 0 &&
                    typeof saved.claimed === 'boolean',
                'Malformed achievement receipt',
                ErrorCode.GameConfig,
            )
        const rule = model.rules.get(row.id)
        const loginRule = [15048, 20003].includes(rule.tokens?.[0]) && rule.supported
        const materialRule = rule.tokens?.[0] === 15010 && rule.supported
        const heroCountRule = rule.tokens?.[0] === 12036 && rule.supported
        const reclamationRule = fieldReclamationRule(rule.tokens) && rule.supported
        const puzzleRule = rule.tokens?.[0] === 12048 && rule.supported
        const homeCurrencyRule = rule.tokens?.[0] === 12029 && rule.supported
        const pointRule = [15029, 16038].includes(rule.tokens?.[0]) && rule.supported
        const playableStar = rule.tokens?.[0] === 15030 && rule.supported
        const scenePlayables = rule.tokens?.[0] === 15031 && rule.supported
        const maximumPriceSale = maxPriceSaleRule(tables, rule.tokens) && rule.supported
        const homeShopPrice = homeShopUnitPriceRule(tables, rule.tokens) && rule.supported
        const collectionRestore = worldCollectionRestoreRule(tables, rule.tokens) && rule.supported
        const toolCollection = toolCollectionRule(tables, rule.tokens) && rule.supported
        const authoritative =
            (rule.supported &&
                [
                    13008, 13086, 13089, 15040, 15013, 16042, 16014, 15092, 15081, 15039, 15041, 13093, 15043, 16020,
                ].includes(rule.tokens?.[0])) ||
            (rule.supported && dormClientRule(tables, rule.tokens)) ||
            (rule.supported && uiClientRule(tables, rule.tokens)) ||
            (rule.supported && crisisAchievementRule(tables, rule.tokens)) ||
            (rule.supported && potentialTrainingProgressRule(tables, rule.tokens)) ||
            (rule.supported && captureCardProgressRule(tables, rule.tokens)) ||
            (rule.supported && rule.tokens?.[0] === 15090) ||
            (rule.supported && npcRosterElementRule(tables, rule.tokens)) ||
            (rule.supported && npcWeatherProgressRule(tables, rule.tokens)) ||
            (rule.supported && starterFormationRule(tables, rule.tokens, row.param)) ||
            !!rule.shopPurchaseAlternative ||
            !!rule.shopClearAlternative ||
            !!rule.cultivation ||
            !!rule.conditionProgram ||
            rule.readingScalar ||
            rule.bossScalar ||
            pointRule ||
            playableStar ||
            scenePlayables ||
            maximumPriceSale ||
            homeShopPrice ||
            collectionRestore ||
            toolCollection ||
            loginRule ||
            materialRule ||
            heroCountRule ||
            reclamationRule ||
            puzzleRule ||
            homeCurrencyRule ||
            ([13005, 13036, 15033, 15034, 16018, 15044, 15026].includes(rule.tokens?.[0]) && rule.supported)
        if (homeCurrencyRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Home currency achievement has no valid terminal receipt',
                ErrorCode.GameConfig,
            )
        if (pointRule || playableStar || scenePlayables)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'World point or playable achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (maximumPriceSale)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Maximum-price sale achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (homeShopPrice)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Home shop price achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (collectionRestore)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Collection restore achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (toolCollection)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Tool collection achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (puzzleRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Pet puzzle achievement has no valid terminal receipt',
                ErrorCode.GameConfig,
            )
        if (reclamationRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Reclamation achievement has no valid terminal receipt',
                ErrorCode.GameConfig,
            )
        if (heroCountRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Owned hero achievement has no valid terminal receipt',
                ErrorCode.GameConfig,
            )
        if (materialRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Material achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        if (loginRule)
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Login achievement has no valid terminal receipt',
                ErrorCode.GameConfig,
            )
        if (
            (rule.supported && dormClientRule(tables, rule.tokens)) ||
            (rule.supported && uiClientRule(tables, rule.tokens)) ||
            (rule.supported && crisisAchievementRule(tables, rule.tokens)) ||
            (rule.supported && potentialTrainingProgressRule(tables, rule.tokens)) ||
            (rule.supported && captureCardProgressRule(tables, rule.tokens)) ||
            (rule.supported && rule.tokens?.[0] === 15090) ||
            (rule.supported && npcRosterElementRule(tables, rule.tokens)) ||
            (rule.supported && npcWeatherProgressRule(tables, rule.tokens)) ||
            (rule.supported && starterFormationRule(tables, rule.tokens, row.param)) ||
            rule.shopPurchaseAlternative ||
            rule.shopClearAlternative ||
            rule.cultivation ||
            rule.readingScalar ||
            rule.conditionProgram ||
            rule.bossScalar ||
            rule.bossCompound ||
            rule.playableCompound ||
            (rule.supported &&
                [13008, 13086, 13089, 15033, 15034, 16018, 15044, 15026, 15040, 15013, 16042, 16014, 15092].includes(
                    rule.tokens?.[0],
                ))
        )
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Verified achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        const conjunction =
            (rule.conditionProgram?.projection === 'all-one-vector' ? rule.conditionProgram : null) ??
            rule.bossCompound ??
            rule.playableCompound
        if (conjunction) {
            if (saved?.leafCounts !== undefined)
                ensure(
                    Array.isArray(saved.leafCounts) &&
                        saved.leafCounts.length === conjunction.leaves.length &&
                        saved.leafCounts.every((n) => n === 0 || n === 1),
                    'Invalid verified achievement leaf progress shape',
                    ErrorCode.GameConfig,
                )
            const leafCounts = rule.conditionProgram
                ? achievementConditionProgramValue(tables, state, rule.conditionProgram, facts)?.counts
                : rule.bossCompound
                  ? worldBossConjunctionCounts(tables, state, conjunction, facts)
                  : playableCompletionConjunctionCounts(tables, state, conjunction, facts)
            if (!leafCounts) continue
            const sameCounts = JSON.stringify(saved?.leafCounts) === JSON.stringify(leafCounts)
            if (saved?.finishTime) {
                // Preserve an existing terminal/import receipt, but never turn
                // its scalar value into invented leaves or source records.
                if (!sameCounts) {
                    ledger.entries[row.id] = { ...saved, leafCounts }
                    changed.push(row.id)
                }
                continue
            }
            const value = leafCounts.reduce((n, count) => n + count, 0),
                complete = leafCounts.every((count) => count === 1)
            // A legacy unfinished receipt can already have the same full
            // progress. Real owned leaves must still create its terminal time.
            if ((!value && !saved) || (value === saved?.value && sameCounts && !complete)) continue
            ledger.entries[row.id] = {
                value,
                leafCounts,
                finishTime: complete ? Math.floor(now) : 0,
                claimed: false,
            }
            changed.push(row.id)
            continue
        }
        if (saved?.finishTime) continue
        const raw = observedValue(tables, model, row, state, completedTasks, facts, now)
        if (raw === null) continue
        ensure(Number.isSafeInteger(raw) && raw >= 0, 'Invalid achievement progress', ErrorCode.GameConfig)
        const value = authoritative ? Math.min(row.param, raw) : Math.max(saved?.value ?? 0, Math.min(row.param, raw))
        if ((!value && !saved) || (value === saved?.value && (!authoritative || value < row.param))) continue
        ledger.entries[row.id] = { value, finishTime: value >= row.param ? Math.floor(now) : 0, claimed: false }
        changed.push(row.id)
    }
    return changed
}

function wireAchievement(model, ledger, id) {
    const saved = ledger.entries[id]
    const rule = model.rules.get(id)
    const conjunction =
        (rule.conditionProgram?.projection === 'all-one-vector' ? rule.conditionProgram : null) ??
        rule.bossCompound ??
        rule.playableCompound
    return {
        id,
        achievement_id: id,
        count: rule.supported
            ? conjunction
                ? (saved?.leafCounts ?? conjunction.leaves.map(() => 0))
                : [saved?.value ?? 0]
            : [],
        finish_time: String(saved?.finishTime ?? 0),
        is_reward: saved?.claimed ?? false,
        sub_ach_id: [],
        sub_ach_fini_time: [],
    }
}

function buildSnapshot(tables, state, selection) {
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state)
    return {
        groups: selection ? [] : model.groups.map((row) => ({ id: row.id, is_reward: false })),
        achievements: (selection ?? model.rows.map((row) => row.id)).map((id) => wireAchievement(model, ledger, id)),
        last_achievement_award_point: ledger.lastAwardPoint,
        achievement_medals: [],
    }
}

export function achievementSnapshot(tables, state, now, selection) {
    observeAchievements(tables, state, now)
    return buildSnapshot(tables, state, selection)
}

export function notifyAchievements(c, selection = []) {
    const changed = new Set([...selection, ...observeAchievements(c.tables, c.state, c.now)])
    if (changed.size) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, [...changed]))
}

export function notifyWorldBossAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((row) => {
                    const rule = model.rules.get(row.id)
                    return rule.supported && (rule.bossScalar || rule.bossCompound)
                })
                .map((row) => row.id),
        )
    if (!selection.size) return
    // Battle reports borrow unrelated branches. Observe only this verified
    // source family and clone its receipt branch before mutating it.
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function notifyCultRankAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((row) => model.rules.get(row.id)?.cultivation?.leaves.some((leaf) => leaf.kind === 80008))
                .map((row) => row.id),
        )
    if (!selection.size) return
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function notifyEnemyBreakAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((row) => model.rules.get(row.id).supported && model.rules.get(row.id).tokens?.[0] === 13086)
                .map((row) => row.id),
        )
    if (!selection.size) return
    // Battle reports borrow this branch; own it before updating only this family.
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function notifyCrisisAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((row) => {
                    const rule = model.rules.get(row.id)
                    return rule.supported && [15057, 15058].includes(rule.tokens?.[0])
                })
                .map((row) => row.id),
        )
    if (!selection.size) return
    // A combat draft borrows unrelated branches. Own the receipt tree before
    // the scoped observer writes, so a later packet failure can roll it back.
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function notifyNpcRosterAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((row) => model.rules.get(row.id).supported && model.rules.get(row.id).tokens?.[0] === 15060)
                .map((row) => row.id),
        )
    if (!selection.size) return
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function notifyNpcWeatherAchievements(c) {
    const model = achievementCatalogue(c.tables),
        selection = new Set(
            model.rows
                .filter((r) => model.rules.get(r.id).supported && model.rules.get(r.id).tokens?.[0] === 15061)
                .map((r) => r.id),
        )
    if (!selection.size) return
    c.state.achievements = structuredClone(c.state.achievements)
    const changed = observeAchievements(c.tables, c.state, c.now, selection)
    if (changed.length) c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, changed))
}

export function achievementPoints(tables, state) {
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state)
    let points = 0
    for (const [id, saved] of Object.entries(ledger.entries)) {
        const row = model.byId.get(Number(id))
        ensure(
            row && saved && Number.isSafeInteger(saved.finishTime) && saved.finishTime >= 0,
            'Unknown or malformed achievement receipt',
            ErrorCode.GameConfig,
        )
        if (saved.finishTime) {
            ensure(saved.value === row.param, 'Incomplete achievement receipt has a finish time', ErrorCode.GameConfig)
            points += row.achPoint
        }
    }
    ensure(Number.isSafeInteger(points) && points <= 0xffffffff, 'Achievement point overflow', ErrorCode.GameConfig)
    return points
}
