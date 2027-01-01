// Reuse verified source validators/getters; boolean syntax belongs to the engine.
import { massKiboCatchRule, massKiboCatchValue } from './mass-kibo.js'
import {
    jiyiAchievementKinds,
    jiyiAchievementRule,
    jiyiAchievementValue,
    jiyiRewardKinds,
    jiyiRewardRule,
    jiyiRewardTarget,
    jiyiRewardValue,
} from './jiyi-pavillion.js'
import { monumentLevelRule, monumentLevelValue } from './home-monument.js'
import { readDraftField } from './dirty-rows.js'
import { taskIdIndex } from './task-id-index.js'
import { specialMissRule, specialMissValue } from './special-miss-progress.js'
import { activityRepeatClearRule, activityRepeatClearValue } from './activity-repeat-clear.js'
import { chatBehaviorRule, chatBehaviorValue } from './chat-behavior-progress.js'
import { chatSpecialMemeRule, chatSpecialMemeValue } from './chat-special-meme-progress.js'
import { friendAcquisitionRule, friendAcquisitionValue } from './friend-acquisition-progress.js'
import { youyouHeavyHitRule, youyouHeavyHitValue } from './youyou-heavy-hit-progress.js'
import { starbornCopyRule, starbornCopyValue } from './starborn-copy-progress.js'
import { handbookCountRule, handbookCountValue } from './pet-handbook-count.js'
import { captureProbabilityRule, captureProbabilityValue } from './capture-probability-progress.js'
import { captureTalentProgressRule, captureTalentProgressValue } from './capture-talent-progress.js'
import { canteenFoodAdditionRule, canteenFoodAdditionValue } from './canteen-food-additions.js'
import { journeyAstraxiomLevelRule, journeyAstraxiomLevelValue } from './journey-astraxiom-level.js'
import { materialClearRule, materialClearValue } from './material-clear-progress.js'
import { enemyBreakRule, enemyBreakValue } from './enemy-break-progress.js'
import { worldPointCompletionRule, worldPointCompletionValue } from './world-point-completion-progress.js'
import {
    petPuzzleProgressRule,
    petPuzzleProgressValue,
    petPuzzleElementRule,
    petPuzzleElementValue,
} from './pet-puzzle-progress.js'
import { petGeneProgressRule, petGeneProgressValue } from './pet-gene-progress.js'
import { petLaborScoreRule, petLaborScoreValue } from './pet-labor-score-progress.js'
import {
    playableStarRule,
    playableStarValue,
    scenePlayableCompletionRule,
    scenePlayableCompletionValue,
} from './playable-completion-progress.js'
import { ornamentProgressRule, ornamentProgressValue } from './ornament-progress.js'
import { worldBossKillRule, worldBossKillValue } from './world-boss-kill-progress.js'
import { taskNodeCompleted } from './tasks.js'
import { noviceTaskValue } from './novice-tasks.js'
import { achievementStateRule, achievementStateValue } from './achievement-state-progress.js'
import { savedDifferentEyesRule, savedDifferentEyesValue } from './appearance-save-progress.js'
import { manualFoodRule, manualFoodValue } from './manual-food-progress.js'
import { petStateAchievementRule, petStateAchievementValue } from './pet-state-achievements.js'
import {
    captureFamilyRule,
    captureFamilyValue,
    captureSpecificRule,
    captureSpecificValue,
} from './capture-family-progress.js'
import { dormClientRule, dormClientValue } from './dorm-client-progress.js'
import { uiClientRule, uiClientValue } from './ui-client-progress.js'
import { crisisAchievementRule, crisisAchievementValue } from './crisis-clear-progress.js'
import { potentialTrainingProgressRule, potentialTrainingProgressValue } from './potential-training-progress.js'
import { captureCardProgressRule, captureCardProgressValue } from './capture-card-progress.js'
import { npcRosterElementRule, npcRosterElementValue } from './npc-duel-roster-progress.js'
import { npcWeatherProgressRule, npcWeatherProgressValue } from './npc-weather-progress.js'
import { starterFormationRule, starterFormationValue } from './starter-formation-progress.js'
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
import { firstShopPurchaseRule, firstShopPurchaseValue } from './shop-first-purchase-progress.js'
import { shopClearDefinition, shopClearAlternativeValue } from './shop-clear-progress.js'
import { homeShopUnitPriceRule, homeShopUnitPriceValue } from './home-shop-unit-price-progress.js'
import { worldCollectionRestoreRule, worldCollectionRestoreValue } from './world-collection-restore-progress.js'
import { toolCollectionRule, toolCollectionValue } from './tool-collection-progress.js'
import { wildEggProgressRule, wildEggProgressValue } from './wild-eggs.js'
import { sceneFirstVisitRule, sceneFirstVisitValue } from './scene-first-visits.js'
import { compileCultCondition, cultAchievementValue } from './cult-achievement-progress.js'
import { petAreaAchievementRule, petAreaAchievementValue } from './pet-area-achievements.js'
import { readingAchievementRule, readingAchievementValue } from './reading-achievements.js'
import { forgeProgressRule, forgeProgressValue } from './forge-progress.js'
import { buildingPlacementRule, buildingPlacementValue } from './building-placement-progress.js'
import { playableCompletionRule, playableCompletionValue } from './playable-completion-progress.js'
import { kiboSurveyScoreRule, kiboSurveyScoreValue } from './activity-kibo-survey.js'
import { worldMaterialCountRule, worldMaterialCountValue } from './world-material-count.js'
import { heroDefeatRule, heroDefeatValue } from './hero-defeat-progress.js'
import { wildDefeatRule, wildDefeatValue } from './wild-defeat-progress.js'
import { petDefeatRule, petDefeatValue } from './pet-defeat-progress.js'
import { weeklyClearRule, weeklyClearValue } from './weekly-dungeons.js'
import { birthdayMailRule, birthdayMailValue } from './mail-received-progress.js'
import { duelVictoryRule, duelVictoryValue } from './novice-duel-victory.js'
import { heroSkillUseRule, heroSkillUseValue } from './hero-skill-use-progress.js'
import { characterSkillConditionKinds, characterSkillRule, characterSkillValue } from './character-skill-progress.js'
import { heroSkillKillRule, heroSkillKillValue } from './hero-skill-kill-progress.js'
import { bossBreakKillRule, bossBreakKillValue } from './boss-break-kill-progress.js'
import { petCombatSpeciesRule, petCombatSpeciesValue } from './pet-combat-species-progress.js'
import { npcEndAliveRule, npcEndAliveValue } from './npc-end-alive-progress.js'
import { npcFastKillRule, npcFastKillValue } from './npc-fast-kill-progress.js'
import { mountNoFoodRule, mountNoFoodValue } from './mount-no-food-progress.js'
import { homeEmptyWorkRule, homeEmptyWorkValue } from './home-empty-work-progress.js'
import { cathbelleReleaseRule, cathbelleReleaseValue } from './cathbelle-release-progress.js'
import { peipeiReleaseRule, peipeiReleaseValue } from './peipei-release-progress.js'
import { morwynConsumeRule, morwynConsumeValue } from './morwyn-consume-progress.js'
import { rubyConsumeRule, rubyConsumeValue } from './ruby-consume-progress.js'
import { npcSingleKiboKillRule, npcSingleKiboKillValue } from './npc-single-kibo-kill-progress.js'
import { overlimitDamageRule, overlimitDamageValue } from './overlimit-damage-progress.js'
import { homeStationProgressRule, homeStationProgressValue } from './home-station-progress.js'
import { npcFirstElementRule, npcFirstElementValue } from './npc-first-element-progress.js'
import { playerDamageProgressRule, playerDamageProgressValue } from './player-damage-progress.js'
import { petSignatureWindowRule, petSignatureWindowValue } from './pet-signature-window-progress.js'
import { comboProgressRule, comboProgressValue } from './combo-progress.js'
import { damagePeakRule, damagePeakValue } from './damage-peak-progress.js'
import { parryProgressRule, parryProgressValue } from './parry-progress.js'
import { petSignatureUseRule, petSignatureUseValue } from './pet-signature-use-progress.js'
import { abyssLevelStarRule, abyssLevelStarValue } from './abyss-level-star-progress.js'
import { characterSummonDamageRule, characterSummonDamageValue } from './character-summon-damage.js'
import { lumiDamageRule, lumiDamageValue } from './lumi-damage.js'
import { xiangziSummonDamageRule, xiangziSummonDamageValue } from './xiangzi-summon-damage.js'
import { characterHealRule, characterHealValue } from './character-heal-progress.js'
import { teraraHealRule, teraraHealValue } from './terara-heal-progress.js'
import { xiaoyuBuffRule, xiaoyuBuffValue } from './xiaoyu-buff-progress.js'
import { nonoBreakRule, nonoBreakValue } from './nono-break-progress.js'
import { abbyBreakRule, abbyBreakValue } from './abby-break-progress.js'
import { bossRageRule, bossRageValue } from './boss-rage-progress.js'
import { pengpengHitRule, pengpengHitValue } from './pengpeng-hit-progress.js'
import { mittySpawnRule, mittySpawnValue } from './mitty-spawn-progress.js'
import { metsaPickupRule, metsaPickupValue } from './metsa-pickup-progress.js'
import { faridahPursuitRule, faridahPursuitValue } from './faridah-pursuit-progress.js'
import { lilyGuardRule, lilyGuardValue } from './lily-guard-progress.js'
import { mapleSecondStageRule, mapleSecondStageValue } from './maple-second-stage-progress.js'
import { bossLowHpRule, bossLowHpValue } from './boss-low-hp-progress.js'

const tail = (t) => t.at(-1),
    one = () => 1,
    positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
let definitions
function registry() {
    if (definitions) return definitions
    const kinds = new Map(),
        keys = new Map()
    const bind = (key, ids, rule, value, target = tail, scopes = ['achievement'], read) => {
        const spec = {
            key,
            rule,
            target,
            scopes,
            read: read ?? ((ctx, leaf) => value(ctx.tables, ctx.state, leaf.tokens, ctx.facts)),
        }
        keys.set(key, spec)
        for (const id of ids) {
            if (!kinds.has(id)) kinds.set(id, [])
            kinds.get(id).push(spec)
        }
    }
    const all = ['achievement', 'daily', 'event-reward']
    bind('chat-behavior', [15086, 15089], chatBehaviorRule, chatBehaviorValue)
    bind('chat-special-meme', [16025], chatSpecialMemeRule, chatSpecialMemeValue)
    bind('friend-acquisition', [15088], friendAcquisitionRule, friendAcquisitionValue)
    bind('youyou-heavy-hit', [16058], youyouHeavyHitRule, youyouHeavyHitValue)
    bind('starborn-copy', [16051], starbornCopyRule, starbornCopyValue)
    bind(
        'activity-repeat-clear',
        [81000],
        (tables, tokens, context) => activityRepeatClearRule(tables, tokens, context.activityId),
        null,
        tail,
        ['event-reward'],
        (context, leaf) =>
            activityRepeatClearValue(
                context.tables,
                context.state,
                leaf.tokens,
                context.activityId,
                context.now,
                context.facts,
            ),
    )
    bind(
        'mass-kibo-catch',
        [13128],
        (t, a, c) => massKiboCatchRule(t, a, c.activityId),
        null,
        tail,
        ['event-reward'],
        (c, l) => massKiboCatchValue(c.state, l.tokens),
    )
    bind(
        'jiyi-pavillion',
        jiyiRewardKinds,
        (t, a, c) => jiyiRewardRule(t, a, c.activityId),
        null,
        jiyiRewardTarget,
        ['event-reward'],
        (c, l) => jiyiRewardValue(c.tables, c.state, l.tokens),
    )
    bind('jiyi-achievement', jiyiAchievementKinds, jiyiAchievementRule, jiyiAchievementValue)
    bind('pet-handbook-count', [33001], handbookCountRule, handbookCountValue, tail, ['event-reward'])
    bind(
        'kibo-survey-score',
        [81011],
        (t, a, c) => kiboSurveyScoreRule(t, a, c.activityId),
        null,
        tail,
        ['event-reward'],
        (c, l) => kiboSurveyScoreValue(c.tables, c.state, l.tokens, c.activityId, c.now, c.facts),
    )
    bind(
        'level',
        [2004],
        (_, t) => t.length === 2 && positive(t[1]),
        null,
        (t) => t[1],
        all,
        (c) => c.state.player.basic_info.lv,
    )
    bind(
        'completed-task',
        [2007],
        (_, t) => t.length === 2 && positive(t[1]),
        null,
        one,
        all,
        (c, l) => {
            const key = 'finish-completed-task-ids'
            if (!c.facts.has(key)) c.facts.set(key, taskIdIndex(readDraftField(c.state, 'taskRecords'), true))
            return Number(c.facts.get(key).has(l.tokens[1]))
        },
    )
    bind(
        'completed-task-node',
        [12045],
        (_, t) => t.length === 3 && t.slice(1).every(positive),
        null,
        one,
        all,
        (c, l) => Number(taskNodeCompleted(c.state, l.tokens[1], l.tokens[2])),
    )
    bind('reading', [13064, 15032], readingAchievementRule, readingAchievementValue, (t) =>
        t[0] === 15032 ? 1 : tail(t),
    )
    bind('world-boss', [15049], worldBossKillRule, worldBossKillValue)
    bind('abyss-level-stars', [15055], abyssLevelStarRule, null, tail, ['achievement'], (c, l) =>
        abyssLevelStarValue(c.tables, c.state, l.tokens, c.now, c.facts, c.schedule),
    )
    bind('pet-state', [15041, 13093, 16020, 16021], petStateAchievementRule, petStateAchievementValue)
    bind('capture-family', [15043], captureFamilyRule, captureFamilyValue)
    bind('capture-specific', [12014], captureSpecificRule, captureSpecificValue)
    bind('dorm', [15075, 15076, 15077], dormClientRule, dormClientValue, (t) => (t[0] === 15076 ? 1 : tail(t)))
    bind('ui-event', [15073, 15080], uiClientRule, uiClientValue)
    bind('crisis', [15057, 15058, 16035], crisisAchievementRule, crisisAchievementValue)
    bind('potential-training', [16043], potentialTrainingProgressRule, potentialTrainingProgressValue)
    bind('capture-card-event', [15084], captureCardProgressRule, captureCardProgressValue)
    bind('capture-probability', [15036], captureProbabilityRule, captureProbabilityValue)
    bind('npc-roster', [15060], npcRosterElementRule, npcRosterElementValue, one)
    bind('npc-weather', [15061], npcWeatherProgressRule, npcWeatherProgressValue, one)
    bind(
        'starter-formation',
        [15082],
        (t, a) => starterFormationRule(t, a, 3),
        starterFormationValue,
        () => 3,
    )
    bind('astraxiom-level', [16042], journeyAstraxiomLevelRule, journeyAstraxiomLevelValue)
    bind('saved-eyes', [15081], savedDifferentEyesRule, savedDifferentEyesValue, one)
    bind('manual-food', [15039], manualFoodRule, manualFoodValue)
    bind('canteen-food', [15013], canteenFoodAdditionRule, canteenFoodAdditionValue)
    bind('capture-talent', [15040, 10243], captureTalentProgressRule, captureTalentProgressValue)
    bind('enemy-break', [13086], enemyBreakRule, enemyBreakValue)
    bind('hero-defeat', [15019, 13070], heroDefeatRule, heroDefeatValue)
    bind('wild-defeat', [15046], wildDefeatRule, wildDefeatValue)
    bind('pet-defeat', [13085], petDefeatRule, petDefeatValue)
    bind('weekly-clears', [15004], weeklyClearRule, weeklyClearValue)
    bind('birthday-mail', [16040], birthdayMailRule, birthdayMailValue)
    bind('duel-victories', [15015], duelVictoryRule, duelVictoryValue)
    bind('hero-skill-use', [13090], heroSkillUseRule, heroSkillUseValue)
    bind('character-skill', characterSkillConditionKinds, characterSkillRule, characterSkillValue)
    bind('character-summon-damage', [16057], characterSummonDamageRule, characterSummonDamageValue)
    bind('lumi-damage', [16056], lumiDamageRule, lumiDamageValue)
    bind('xiangzi-summon-damage', [16071], xiangziSummonDamageRule, xiangziSummonDamageValue)
    bind('character-heal', [16068], characterHealRule, characterHealValue)
    bind('terara-heal', [16055], teraraHealRule, teraraHealValue)
    bind('xiaoyu-buff', [16065], xiaoyuBuffRule, xiaoyuBuffValue)
    bind('nono-break', [16054], nonoBreakRule, nonoBreakValue)
    bind('abby-break', [16063], abbyBreakRule, abbyBreakValue)
    bind('boss-rage', [16026], bossRageRule, bossRageValue)
    bind('pengpeng-hit', [16061], pengpengHitRule, pengpengHitValue)
    bind('mitty-spawn', [16062], mittySpawnRule, mittySpawnValue)
    bind('metsa-pickup', [16064], metsaPickupRule, metsaPickupValue)
    bind('faridah-pursuit', [16059], faridahPursuitRule, faridahPursuitValue)
    bind('lily-guard', [16060], lilyGuardRule, lilyGuardValue)
    bind('maple-second-stage', [16070], mapleSecondStageRule, mapleSecondStageValue)
    bind('boss-low-hp', [16072], bossLowHpRule, bossLowHpValue, one)
    bind('hero-skill-kill', [13091], heroSkillKillRule, heroSkillKillValue)
    bind('boss-break-kill', [15050], bossBreakKillRule, bossBreakKillValue)
    bind('pet-combat-species', [15047], petCombatSpeciesRule, petCombatSpeciesValue)
    bind('npc-end-alive', [15063, 15064, 15066, 15068, 15069], npcEndAliveRule, npcEndAliveValue, one)
    bind('npc-fast-kill', [15067], npcFastKillRule, npcFastKillValue, one)
    bind('mount-no-food', [15083], mountNoFoodRule, mountNoFoodValue)
    bind('home-empty-work', [15091], homeEmptyWorkRule, homeEmptyWorkValue)
    bind('cathbelle-release', [16067], cathbelleReleaseRule, cathbelleReleaseValue)
    bind('peipei-release', [16069], peipeiReleaseRule, peipeiReleaseValue)
    bind('morwyn-consume', [16052], morwynConsumeRule, morwynConsumeValue, (tokens) => tokens[2])
    bind('ruby-consume', [16066], rubyConsumeRule, rubyConsumeValue)
    bind('npc-single-kibo-kill', [15065], npcSingleKiboKillRule, npcSingleKiboKillValue, one)
    bind('overlimit-damage', [15052], overlimitDamageRule, overlimitDamageValue)
    bind('home-precise-station', [15025], homeStationProgressRule, homeStationProgressValue, one)
    bind('npc-first-element', [15062], npcFirstElementRule, npcFirstElementValue, one)
    bind('player-damage-total', [13088], playerDamageProgressRule, playerDamageProgressValue)
    bind('pet-signature-window', [13082], petSignatureWindowRule, petSignatureWindowValue)
    bind('player-combo', [15053, 15054], comboProgressRule, comboProgressValue)
    bind('player-damage-peak', [13087], damagePeakRule, damagePeakValue)
    bind('parry-success', [15051], parryProgressRule, parryProgressValue)
    bind('pet-signature-use', [12262], petSignatureUseRule, petSignatureUseValue)
    bind('special-miss', [13089], specialMissRule, specialMissValue)
    bind('pet-gene', [15044], petGeneProgressRule, petGeneProgressValue)
    bind('pet-labor', [15026], petLaborScoreRule, petLaborScoreValue)
    bind('playable-star', [15030], playableStarRule, playableStarValue)
    bind('scene-playables', [15031], scenePlayableCompletionRule, scenePlayableCompletionValue, one)
    bind('playable-completion', [13060], playableCompletionRule, playableCompletionValue)
    bind('all-world-points', [15029, 16038], worldPointCompletionRule, worldPointCompletionValue, one)
    bind('pet-starsoul', [15045], petStarSoulProgressRule, petStarSoulProgressValue)
    bind('entrust-stars', [12252], entrustStarProgressRule, entrustStarProgressValue)
    bind('hero-favor', [13007], heroFavorProgressRule, heroFavorProgressValue)
    bind('hero-rank', [12055], heroRankProgressRule, heroRankProgressValue)
    bind('hero-count', [12036], heroCountProgressRule, heroCountProgressValue)
    bind(
        'reclaimed-fields',
        [12031, 12066],
        (_, t) => fieldReclamationRule(t),
        null,
        tail,
        ['achievement'],
        (c, l) => fieldReclamationValue(c.state, l.tokens, c.facts),
    )
    bind('max-price-sale', [15023], maxPriceSaleRule, maxPriceSaleValue, one)
    bind('pet-puzzles', [12048], (_, t) => petPuzzleProgressRule(t), petPuzzleProgressValue)
    bind('pet-puzzle-elements', [12244], petPuzzleElementRule, petPuzzleElementValue)
    bind('production', [12018], productionProgressRule, productionProgressValue)
    bind('forge', [15072], forgeProgressRule, forgeProgressValue)
    bind('material-clears', [15010], materialClearRule, materialClearValue)
    bind('production-category', [15021], productionCategoryRule, productionCategoryValue)
    bind('building-placement', [15020, 13096], buildingPlacementRule, buildingPlacementValue)
    bind('home-monument', [16095], monumentLevelRule, monumentLevelValue)
    bind('cooking-variety', [12210], cookingVarietyRule, cookingVarietyValue)
    bind('card-stock', [15022], captureCardStockRule, captureCardStockValue)
    bind('home-orders', [15003], homeOrderProgressRule, homeOrderProgressValue)
    bind('home-currency', [12029], homeCurrencyProgressRule, homeCurrencyProgressValue)
    bind('farm-harvest', [12005, 15090], farmHarvestProgressRule, farmHarvestProgressValue)
    bind('login-days', [15048, 20003], loginDayProgressRule, loginDayProgressValue)
    bind(
        'state-counter',
        [12046, 12072, 13104, 15017, 16022],
        (_, t, ctx) => (ctx.scope === 'achievement' || t[0] === 12046) && achievementStateRule(t),
        achievementStateValue,
        tail,
        ['achievement', 'event-reward'],
    )
    bind('ornaments', [12212, 12275, 13005, 13036, 15033, 15034, 16018], ornamentProgressRule, ornamentProgressValue)
    bind('home-shop-unit-price', [15024], homeShopUnitPriceRule, homeShopUnitPriceValue, (t) => t[1])
    bind('world-collection-restore', [13106], worldCollectionRestoreRule, worldCollectionRestoreValue)
    bind('tool-collection', [12047], toolCollectionRule, toolCollectionValue)
    bind('world-material-collection', [12003], worldMaterialCountRule, null, tail, ['achievement'], (c) =>
        worldMaterialCountValue(c.state),
    )
    bind(
        'wild-eggs',
        [13008],
        (_, t) => wildEggProgressRule(t),
        null,
        tail,
        ['achievement'],
        (c, l) => wildEggProgressValue(c.state, l.tokens),
    )
    bind('first-scene-visit', [15092], sceneFirstVisitRule, sceneFirstVisitValue, one)
    bind('pet-area', [16014], petAreaAchievementRule, petAreaAchievementValue, one)
    bind(
        'shared-counter',
        [13002, 13006, 13035, 11006, 12014],
        (_, t) => {
            const [k, ...a] = t
            if (k === 13002) return a.length === 2
            if (k === 13006 || k === 13035) return a.length === 3 && a[0] === 0
            if (k === 11006) return a.length <= 1
            return a.length === 3 && a[0] === 0 && a[1] === 0
        },
        null,
        (t, ctx) => (t.length === 1 ? (ctx.root ? ctx.target : null) : tail(t)),
        ['achievement'],
        (c, l) =>
            noviceTaskValue(c.tables, c.state, { finishCondition: l.tokens.join('#'), param: l.target }, l.tokens),
    )
    bind('first-shop-purchase', [12013], firstShopPurchaseRule, null, one, ['achievement'], (c, l) =>
        firstShopPurchaseValue(c.state, { shops: [l.tokens[1]] }),
    )
    definitions = { kinds, keys }
    return definitions
}
export function compileRegisteredFinishSource(ctx, tokens, root) {
    // Cultivation is one canonical source for all finishCondition consumers.
    // In particular80003 keeps only current configured endings, as selected.
    if ([16044, 16045, 80003, 80005, 80008, 80009, 80011, 80013, 80014, 80015].includes(tokens[0])) {
        const definition = compileCultCondition(ctx.tables, tokens)
        if (!definition || (ctx.activityId !== undefined && definition.activity !== ctx.activityId)) return null
        return {
            sourceKey: 'cultivation',
            definition,
            target: definition.target ?? definition.rank,
            // Notification channels refine an event scope without changing
            // the shared evaluator, read cache key or cultivation tags.
            ...(definition.kind === 80008 ? { notificationSources: ['cult-rank'] } : {}),
        }
    }
    if (tokens[0] === 15018 && ctx.scope === 'achievement') {
        if (
            tokens.length !== 2 ||
            !positive(tokens[1]) ||
            ctx.tables.find('common_condition', 15018)?.name !== 'ShopClear'
        )
            return null
        const definition = shopClearDefinition(ctx.tables, tokens[1])
        return definition ? { sourceKey: 'shop-clear', definition, target: 1 } : null
    }
    for (const spec of registry().kinds.get(tokens[0]) ?? []) {
        if (!spec.scopes.includes(ctx.scope) || !spec.rule(ctx.tables, tokens, ctx)) continue
        const target = spec.target(tokens, { ...ctx, root })
        if (positive(target)) return { sourceKey: spec.key, target }
    }
    return ctx.resolveScoped?.(tokens, { ...ctx, root }) ?? null
}
// Dependency metadata may conservatively union producers shared by a kind.
// Evaluation still selects its original scoped reader; no scope is aliased.
export function registeredFinishSourceKeys(kind) {
    return [...new Set((registry().kinds.get(kind) ?? []).map((spec) => spec.key))]
}
export function readRegisteredFinishSource(ctx, leaf) {
    if (leaf.sourceKey === 'cultivation') {
        if (leaf.tokens[0] === 80008 && ctx.rankFacts?.has(leaf.definition.activity)) {
            const fact = ctx.rankFacts.get(leaf.definition.activity)
            return Number(!!fact && fact.qualification > 0 && fact.qualification <= leaf.definition.threshold)
        }
        return cultAchievementValue(
            ctx.state,
            { leaves: [leaf.definition], alternative: false },
            { tables: ctx.tables, now: ctx.now, facts: ctx.facts, schedule: ctx.schedule },
        )
    }
    if (leaf.sourceKey === 'shop-clear')
        return shopClearAlternativeValue(
            ctx.state,
            { definitions: [leaf.definition] },
            ctx.now,
            ctx.facts,
            ctx.schedule,
        )
    const spec = registry().keys.get(leaf.sourceKey)
    return spec ? spec.read(ctx, leaf) : (ctx.readScoped?.(ctx, leaf) ?? null)
}
