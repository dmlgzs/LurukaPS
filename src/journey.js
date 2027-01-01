import { inactiveMainHeroForms } from './main-hero.js'
import { petView } from './roster-draft.js'
import { readDraftField } from './query-draft.js'
import { requestProgressWrite } from './request-writes.js'
import { petFruitUseFacts, petFruitUseRule, petFruitUseValue } from './pet-fruit-use-progress.js'
import { observeRows, writableRows, sealProgressRows, readDraftBranch } from './dirty-rows.js'
import { mutationChoiceRule, mutationChoiceValue, mutationChoiceRevision } from './mutation-choice-progress.js'
import { heroPhotoRule, heroPhotoValue, heroPhotoRevision } from './hero-photo-progress.js'
import { crisisClearRule, crisisClearValue } from './crisis-clear-progress.js'
import { crisisRevision } from './crisis-dungeons.js'
import { petPuzzleJourneyProgressRule, petPuzzleJourneyProgressValue } from './pet-puzzle-progress.js'
import puzzlePolicy from '../configs/journey-puzzle-policy.json' with { type: 'json' }
import { captureTalentProgressRule, captureTalentProgressValue } from './capture-talent-progress.js'
import {
    duelTeachingProgressRule,
    duelTeachingProgressValue,
    duelTeachingProgressSignature,
} from './duel-teaching-progress.js'
import { npcDuelConditionRule, npcDuelConditionValue, npcDuelConditionFacts } from './npc-duel-condition-progress.js'
import { treePlantRule, treePlantValue, treePlantRevision } from './tree-plant-progress.js'
import { levelUpSuccessFacts, levelUpSuccessRule, levelUpSuccessValue } from './level-up-success.js'
import { journeyDuelAreaRule, journeyDuelAreaValue, journeyDuelAreaSignature } from './journey-duel-area.js'
import {
    journeyAstraxiomLevelRule,
    journeyAstraxiomLevelValue,
    journeyAstraxiomLevelSignature,
} from './journey-astraxiom-level.js'
import { materialClearRule, materialClearValue, materialClearRevision } from './material-clear-progress.js'
import { journeyAbyssRule, journeyAbyssValue } from './journey-abyss.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeCompleted } from './tasks.js'
import { conditionTimeValue } from './condition-time.js'
import { journeyUnlockText } from './journey-unlock-text.js'
import { worldMapUnlocked } from './world-map-unlocks.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { abyssTables } from './abyss-catalog.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { guidedConditionValue } from './guided-conditions.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { achievementStateValue } from './achievement-state-progress.js'
import { productionProgressRule, productionProgressValue } from './production-progress.js'
import { forgeProgressRule, forgeProgressValue, forgeProgressRevision } from './forge-progress.js'
import { worldChestsOpened } from './world-chest-progress.js'
import { heroRankProgressRule, heroRankProgressValue } from './hero-rank-progress.js'
import {
    compileJourneyUnlocks,
    journeyRegularStage,
    journeyReputationFacts,
    journeySystemFacts,
} from './journey-unlocks.js'
import { petStarSoulProgressRule, petStarSoulProgressValue } from './pet-star-soul-progress.js'
import { worldCollectionProgressRule, worldCollectionProgressValue } from './world-collection-progress.js'
import { wildEggProgressRule, wildEggProgressValue, wildEggProgressRevision } from './wild-eggs.js'
import { resourceBuildingProgressRule, resourceBuildingProgressValue } from './resource-building-progress.js'
import { workerAssignmentProgressRule, workerAssignmentProgressValue } from './worker-assignment-progress.js'
import { homeOrderProgressRule, homeOrderProgressValue } from './home-order-progress.js'
import { farmHarvestProgressRule, farmHarvestProgressValue } from './farm-harvest-progress.js'
import { heroGiftProgressFacts, heroGiftProgressRule, heroGiftProgressValue } from './hero-gift-progress.js'
import { countHeroesAtFavorLevel } from './hero-favor-progress.js'
import { journeyHomeOrderRule, journeyHomeOrderValue } from './journey-home-order.js'
import {
    journeySoulWearRule,
    journeySoulWearValue,
    journeyTeamSoulRule,
    journeyTeamSoulValue,
    journeyTeamSoulSignature,
} from './journey-soul-wear.js'
import { hatchSuccessProgress } from './hatch-effects.js'
import { hasPermanentDormResident } from './home-dorm.js'
import { effectiveFormationManager } from './formation-scope.js'
import { homeKiboProgressValue } from './home-kibo-progress.js'
import { ornamentProgressRule, ornamentProgressValue } from './ornament-progress.js'
import { homeAggregateClaimCount } from './home-aggregate-progress.js'
import { homeSaleIncomeRule, homeSaleIncomeValue, homeSaleIncomeSignature } from './home-sale-income-progress.js'
import { journeyAbyssStarsRule, journeyAbyssStars } from './journey-abyss-stars.js'
import { shopPurchaseRule, shopPurchaseValue, shopPurchaseRevision } from './shop-purchase-progress.js'
import { resourceSpendingRule, resourceSpendingValue, resourceSpendingRevision } from './resource-spending-progress.js'
import { worldBossKillRule, worldBossKillValue, worldBossKillRevision } from './world-boss-kill-progress.js'
import { petEvolutionProgressRule, petEvolutionProgressValue } from './pet-evolution-progress.js'
import { petGeneProgressRule, petGeneProgressValue } from './pet-gene-progress.js'
import {
    worldPointCompletionRule,
    worldPointCompletionValue,
    worldPointCompletionSignature,
} from './world-point-completion-progress.js'
import {
    playableCompletionRule,
    playableCompletionValue,
    playableCompletionRevision,
    playableStarRule,
    playableStarValue,
} from './playable-completion-progress.js'

const models = new WeakMap()
const integers = (text, separator = '|') =>
    String(text || '')
        .split(separator)
        .filter(Boolean)
        .map(Number)
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const shared = new Set([12027, 12033, 12040, 12067, 12070, 13020, 13044, 15013])
const direct = new Set([
    12058, 12100, 15000, 15001, 11002, 12092, 13111, 2007, 12014, 12045, 12046, 12072, 12212, 12229, 12235, 13002,
    13005, 13006, 13035, 13036, 13104, 13124, 15017, 15027, 15042, 12061, 15012, 12275, 15049, 12026, 13060, 15029,
    16038, 15030, 15038, 16074, 15033, 16018, 15044, 16042, 13071, 15071, 16016, 2503, 16073, 12253, 13110, 15040,
    15070, 12240,
])
function supportedShape(tokens, tables) {
    if (tokens[0] === 12240) return mutationChoiceRule(tables, tokens)
    if (tokens[0] === 13008) return wildEggProgressRule(tokens)
    if (tokens[0] === 15070) return duelTeachingProgressRule(tables, tokens)
    if (tokens[0] === 15040) return captureTalentProgressRule(tables, tokens)
    if (tokens[0] === 13110) return petPuzzleJourneyProgressRule(tokens)
    if (tokens[0] === 12253) return crisisClearRule(tables, tokens)
    if (tokens[0] === 16073) return heroPhotoRule(tables, tokens)
    if ([16016, 2503].includes(tokens[0])) return petFruitUseRule(tables, tokens)
    if ([13071, 15071].includes(tokens[0])) return npcDuelConditionRule(tokens)
    if (tokens[0] === 12058) return treePlantRule(tables, tokens)
    if (tokens[0] === 12100) return journeyDuelAreaRule(tables, tokens)
    if (tokens[0] === 16042) return journeyAstraxiomLevelRule(tables, tokens)
    if ([15000, 15001].includes(tokens[0])) return levelUpSuccessRule(tokens)
    if (tokens[0] === 15044) return petGeneProgressRule(tables, tokens)
    if (tokens[0] === 16074) return homeSaleIncomeRule(tables, tokens)
    if (tokens[0] === 12061) return shopPurchaseRule(tables, tokens)
    if (tokens[0] === 15012) return resourceSpendingRule(tables, tokens)
    if (tokens[0] === 15049) return worldBossKillRule(tables, tokens)
    if (tokens[0] === 12026) return petEvolutionProgressRule(tables, tokens)
    if (tokens[0] === 13060) return playableCompletionRule(tables, tokens)
    if (tokens[0] === 15030) return playableStarRule(tables, tokens)
    if ([15029, 16038].includes(tokens[0])) return worldPointCompletionRule(tables, tokens)
    const [kind, ...p] = tokens,
        positive = (values) => values.every((v) => uint(v) && v > 0)
    if (kind === 11002) return p.length === 2 && p[0] === 0 && uint(p[1]) && p[1] > 0
    if (kind === 12092) return p.length === 1 && p[0] === 0
    if (kind === 15027) return p.length === 1 && positive(p)
    if (kind === 15042) return p.length === 2 && positive(p) && tables.get('pet_level').some((row) => row.lv === p[0])
    if ([12212, 12275, 13005, 13036, 15033, 16018].includes(kind)) return ornamentProgressRule(tables, tokens)
    if ([2007, 13020, 15017].includes(kind)) return p.length === 1 && positive(p)
    if ([12027, 12045, 12229, 13002, 13044, 13104, 15013].includes(kind)) return p.length === 2 && positive(p)
    if (kind === 12014) return p.length === 3 && p[0] === 0 && p[1] === 0 && p[2] > 0
    if ([12046, 13006, 13035].includes(kind))
        return p.length === (kind === 12046 ? 2 : 3) && p[0] === 0 && positive(p.slice(1))
    if (kind === 12235) return journeySoulWearRule(tokens)
    if (kind === 15038) return journeyTeamSoulRule(tables, tokens)
    if (kind === 12033) return p.length === 5 && positive(p)
    if (kind === 12040) return p.length === 3 && p[0] > 0 && p[1] >= 0 && p[2] > 0
    if (kind === 12067) return p.length === 3 && positive(p)
    if (kind === 12070) return p.length === 2 && [1, 2].includes(p[0]) && uint(p[1]) && p[1] > 0
    if (kind === 13111) return journeyAbyssRule(tables, tokens)
    if (kind === 13124) return journeyAbyssStarsRule(tables, tokens)
    if (kind === 15072) return forgeProgressRule(tables, tokens)
    if (kind === 12018) return productionProgressRule(tables, tokens)
    if (kind === 12055) return heroRankProgressRule(tables, tokens)
    if (kind === 15045) return petStarSoulProgressRule(tables, tokens)
    if (kind === 13039) return worldCollectionProgressRule(tables, tokens)
    if (kind === 12016) return resourceBuildingProgressRule(tables, tokens)
    if (kind === 12247) return workerAssignmentProgressRule(tables, tokens)
    if (kind === 15010) return materialClearRule(tables, tokens)
    if (kind === 15003) return homeOrderProgressRule(tables, tokens)
    if (kind === 13099) return journeyHomeOrderRule(tables, tokens)
    if (kind === 12062) return farmHarvestProgressRule(tables, tokens)
    if ([12227, 12228].includes(kind)) return heroGiftProgressRule(tokens)
    if (kind === 12072) return p.length === 2 && p[0] === 0 && uint(p[1]) && p[1] > 0
    return false
}
// These are domains, not per-target exceptions. Other condition kinds remain
// represented in the full wire catalogue and in the coverage report.
export function journeyModel(tables) {
    if (models.has(tables)) return models.get(tables)
    const targets = tables.get('journey_task_target')
    const tasks = tables.get('journey_task'),
        tabs = tables.get('journey_tab')
    const byTarget = new Map(),
        byTask = new Map(),
        owner = new Map(),
        byKind = new Map()
    const guided = new Map(tables.get('task_condition').map((r) => [r.condition, r]))
    for (const row of targets) {
        const tokens = integers(row.condition)
        ensure(
            uint(row.id) &&
                row.id > 0 &&
                !byTarget.has(row.id) &&
                tokens.length > 0 &&
                tokens.every(uint) &&
                uint(row.targetParam) &&
                row.targetParam > 0 &&
                uint(row.completePoint),
            'Invalid journey target configuration',
            ErrorCode.JourneyConfError,
        )
        row.tokens = tokens
        row.supported =
            (direct.has(tokens[0]) ||
                shared.has(tokens[0]) ||
                [
                    12018, 12055, 15045, 13039, 13008, 15003, 13099, 12227, 12228, 15072, 12062, 12016, 15010, 12247,
                ].includes(tokens[0])) &&
            supportedShape(tokens, tables) &&
            (tokens[0] !== 12058 || tokens[2] === row.targetParam) &&
            (tokens[0] !== 12100 || tokens[2] === row.targetParam) &&
            (![13071, 15071].includes(tokens[0]) || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 13111 || row.targetParam === 1) &&
            (tokens[0] !== 12092 || row.targetParam === 1) &&
            (tokens[0] !== 13124 || row.targetParam === 1) &&
            (tokens[0] !== 12061 || row.targetParam === 1) &&
            (![15000, 15001].includes(tokens[0]) || row.targetParam === 1) &&
            (tokens[0] !== 16073 || row.targetParam === 1) &&
            (tokens[0] !== 12253 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 13110 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 15040 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 15070 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 15012 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 15049 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 12026 || tokens.at(-1) === row.targetParam) &&
            (tokens[0] !== 13060 || tokens.at(-1) === row.targetParam) &&
            (![15029, 16038].includes(tokens[0]) || row.targetParam === 1) &&
            (tokens[0] !== 15030 || row.targetParam === 1) &&
            (tokens[0] !== 16042 || tokens.at(-1) === row.targetParam) &&
            (![
                11002, 12018, 12055, 12070, 12072, 12212, 13005, 13036, 15042, 15045, 13039, 13008, 15003, 13099, 12227,
                12228, 15072, 12062, 12016, 15010, 15027, 12247, 12275, 15038, 16074, 15033, 16018, 15044, 16016, 2503,
                12240,
            ].includes(tokens[0]) ||
                tokens.at(-1) === row.targetParam)
        row.guidedId = guided.get(row.condition)?.id
        byTarget.set(row.id, row)
        if (!byKind.has(tokens[0])) byKind.set(tokens[0], [])
        byKind.get(tokens[0]).push(row)
    }
    for (const row of tasks) {
        const ids = integers(row.param)
        ensure(
            uint(row.id) &&
                row.id > 0 &&
                !byTask.has(row.id) &&
                ids.length > 0 &&
                ids.every((id) => byTarget.has(id)) &&
                [0, 1].includes(row.taskType) &&
                tabs.some((tab) => tab.id === row.tabId),
            'Invalid journey task configuration',
            ErrorCode.JourneyConfError,
        )
        const unlockCondition = journeyUnlockText(row)
        byTask.set(row.id, {
            ...row,
            ids,
            unlockCondition,
            unlockRules: compileJourneyUnlocks(tables, unlockCondition),
        })
        for (const id of ids) {
            ensure(!owner.has(id), 'Journey target has multiple owners', ErrorCode.JourneyConfError)
            owner.set(id, row.id)
        }
    }
    // CBT3 retains twenty unreferenced target rows (including seventeen old
    // auto-reward tutorial rows). They are not active tasks or free rewards.
    const compiledTabs = tabs.map((row) => ({
        ...row,
        unlockRules: compileJourneyUnlocks(tables, journeyUnlockText(row)),
    }))
    const regularStage = journeyRegularStage(tables)
    // Only task-to-task 12096 edges can be projected incrementally. Other
    // consumers (tabs, page visibility, target rules) need the full snapshot.
    const completionChildren = new Map()
    for (const task of byTask.values())
        for (const [kind, parent] of task.unlockRules) {
            if (kind !== 12096) continue
            if (!completionChildren.has(parent)) completionChildren.set(parent, [])
            completionChildren.get(parent).push(task.id)
        }
    const fullOnCompletion =
        [...compiledTabs.map((t) => t.unlockRules), regularStage].some((rules) =>
            rules.some(([kind]) => kind === 12096),
        ) || targets.some((t) => t.supported && t.tokens[0] === 12096)
    const sourceTasks = new Set(),
        sourceNodes = new Map(),
        sourceEntrusts = new Set(),
        sourceReputations = new Set(),
        sourceSystems = new Set(),
        sourceTimes = new Set(),
        sourceMaps = new Map(),
        sourceActiveTasks = new Set()
    const index = ([kind, id, node]) => {
        if (kind === 2554) sourceMaps.set(id + ':' + node, [id, node])
        if (kind === 13044) sourceEntrusts.add(id)
        if (kind === 61001) sourceReputations.add(id)
        if (kind === 12042) sourceSystems.add(id)
        if (kind === 2007) sourceTasks.add(id)
        if (kind === 2008) sourceActiveTasks.add(id)
        if (kind === 16075) sourceTimes.add(id)
        if (kind === 12045) {
            sourceTasks.add(id)
            if (!sourceNodes.has(id)) sourceNodes.set(id, new Set())
            sourceNodes.get(id).add(node)
        }
    }
    for (const row of [...compiledTabs, ...byTask.values()]) for (const rule of row.unlockRules) index(rule)
    for (const rule of regularStage) index(rule)
    for (const row of targets) if (row.supported) index(row.tokens)
    const model = {
        regularStage,
        completionChildren,
        fullOnCompletion,
        targets,
        tasks: [...byTask.values()],
        tabs: compiledTabs,
        tabById: new Map(compiledTabs.map((row) => [row.id, row])),
        byTarget,
        byTask,
        owner,
        byKind,
        referencedTargets: targets.filter((r) => owner.has(r.id)),
        supportedKinds: [...byKind.keys()].filter((kind) => byKind.get(kind).some((row) => row.supported)),
        sourceTaskIds: [...sourceTasks].sort((a, b) => a - b),
        sourceTaskSet: sourceTasks,
        sourceNodePairs: [...sourceNodes]
            .flatMap(([id, nodes]) => [...nodes].map((node) => [id, node]))
            .sort((a, b) => a[0] - b[0] || a[1] - b[1]),
        sourceNodes,
        sourceEntrustIds: [...sourceEntrusts].sort((a, b) => a - b),
        sourceReputationIds: [...sourceReputations].sort((a, b) => a - b),
        sourceSystemIds: [...sourceSystems].sort((a, b) => a - b),
        sourceTimeIds: [...sourceTimes].sort((a, b) => a - b),
        mapFacts: (state) =>
            sourceMaps.size
                ? new Map(
                      [...sourceMaps].map(([key, [id, expected]]) => [
                          key,
                          Number(worldMapUnlocked(tables, state, id, expected)),
                      ]),
                  )
                : null,
        sourceActiveTaskIds: [...sourceActiveTasks].sort((a, b) => a - b),
        timeFacts: (now) => new Map([...sourceTimes].map((id) => [id, conditionTimeValue(tables, id, now)])),
        systemFacts: (state) => journeySystemFacts(tables, model.sourceSystemIds, state),
        worldPointSignature: (state) => worldPointCompletionSignature(tables, state),
        duelAreaSignature: (state) => journeyDuelAreaSignature(tables, state),
        astraxiomLevelSignature: (state) => journeyAstraxiomLevelSignature(tables, state),
        duelTeachingSignature: (state) => duelTeachingProgressSignature(tables, state),
        sourceAbyssIds: [
            ...new Set(targets.filter((row) => row.supported && row.tokens[0] === 13111).map((row) => row.tokens[1])),
        ].sort((a, b) => a - b),
        abyssPassedValue: (state, id) => journeyAbyssValue(tables, state, id),
        abyssSignature: (state) =>
            model.sourceAbyssIds.map((id) => `${id}:${model.abyssPassedValue(state, id)}`).join(','),
        abyssStarSignature: (state, now, facts = new Map()) => {
            return [1, 2, 3].map((mode) => journeyAbyssStars(tables, state, mode, now, facts)).join(',')
        },
    }
    models.set(tables, model)
    return model
}
export function journeyLedger(state) {
    const ledger = (state.journey ??= { version: 1, targets: {}, tasks: {}, traceId: 0, pointMask: 0, windowShow: 0 })
    ledger.targetRevision ??= 0
    ledger.claimRevision ??= 0
    ledger.unlockRevision ??= 0
    return checkedJourneyLedger(ledger)
}
function checkedJourneyLedger(ledger) {
    ensure(
        ledger?.version === 1 &&
            readDraftField(ledger, 'targets') &&
            !Array.isArray(readDraftField(ledger, 'targets')) &&
            ledger.tasks &&
            !Array.isArray(ledger.tasks) &&
            [
                ledger.traceId,
                ledger.pointMask,
                ledger.windowShow,
                ledger.targetRevision,
                ledger.claimRevision,
                ledger.unlockRevision ?? 0,
            ].every(uint),
        'Malformed journey ledger',
        ErrorCode.JourneyTypeDateError,
    )
    return ledger
}
function permanentPets(state) {
    const trial = new Set((state.trialGroup?.pets ?? []).map((p) => String(p.guid)))
    return (petView(state) ?? []).filter((p) => !p.trail && !trial.has(String(p.guid)))
}
function petTeamSelection(state) {
    const manager = effectiveFormationManager(state, true),
        group = manager?.groups.find((row) => row.id === manager.cur_group),
        ids = (group?.heros ?? [])
            .filter((slot) => String(slot.hero_id ?? '0') !== '0')
            .map((slot) => String(slot.pet_id ?? '0'))
            .filter((id) => id !== '0')
    return { ids, signature: JSON.stringify([manager?.type ?? 0, group?.id ?? 0, ids]) }
}
function petTeamLevels(state, facts) {
    const key = 'current-permanent-pet-team-levels'
    if (!facts.has(key)) {
        const ids = new Set(petTeamSelection(state).ids),
            seen = new Set(),
            levels = []
        for (const pet of permanentPets(state)) {
            const id = String(pet.guid)
            if (!ids.has(id)) continue
            ensure(
                !seen.has(id) && uint(pet.lv) && pet.lv > 0,
                'Invalid carried pet identity or level',
                ErrorCode.GameConfig,
            )
            seen.add(id)
            levels.push(pet.lv)
        }
        facts.set(key, levels)
    }
    return facts.get(key)
}
export function journeyValue(tables, state, row, facts = new Map(), now) {
    if (row.tokens[0] === 12240 && row.supported) return mutationChoiceValue(state)
    if (row.tokens[0] === 15070 && row.supported) return duelTeachingProgressValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 15040 && row.supported) return captureTalentProgressValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 13110 && row.supported)
        return puzzlePolicy.countOnlyAfterUnlock
            ? (readDraftField(readDraftField(state, 'journey'), 'targets')?.[row.id]?.value ?? 0)
            : petPuzzleJourneyProgressValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 12253 && row.supported) return crisisClearValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 16073 && row.supported) return heroPhotoValue(tables, state, row.tokens)
    if ([16016, 2503].includes(row.tokens[0]) && row.supported) return petFruitUseValue(tables, state, row.tokens)
    if ([13071, 15071].includes(row.tokens[0]) && row.supported) return npcDuelConditionValue(row.tokens, state)
    if (row.tokens[0] === 12058 && row.supported) return treePlantValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 12100 && row.supported) return journeyDuelAreaValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 16042 && row.supported) return journeyAstraxiomLevelValue(tables, state, row.tokens, facts)
    if ([15000, 15001].includes(row.tokens[0]) && row.supported) return levelUpSuccessValue(state, row.tokens)
    if (row.tokens[0] === 15044 && row.supported) return petGeneProgressValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 16074 && row.supported) {
        const earned = homeSaleIncomeValue(tables, state, row.tokens, facts)
        const captured = readDraftField(state, 'journey')?.capturedSaleIncome
        return earned === null || !uint(captured) ? earned : Math.min(0xffffffff, captured + earned)
    }
    if (row.tokens[0] === 12061) return shopPurchaseValue(tables, state, row.tokens)
    if (row.tokens[0] === 15012 && row.supported) return resourceSpendingValue(tables, state, row.tokens)
    if (row.tokens[0] === 15049 && row.supported) return worldBossKillValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 12026 && row.supported) return petEvolutionProgressValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 13060 && row.supported) return playableCompletionValue(tables, state, row.tokens, facts)
    if (row.tokens[0] === 15030 && row.supported)
        return Number(playableStarValue(tables, state, row.tokens, facts) >= row.tokens[2])
    if ([15029, 16038].includes(row.tokens[0]) && row.supported)
        return worldPointCompletionValue(tables, state, row.tokens, facts)
    const [kind, ...p] = row.tokens,
        heroes = () => readDraftField(state.player, 'heros_info').heros.filter((h) => !h.trail)
    if (!row.supported) return null
    if (kind === 11002) return hatchSuccessProgress(state).count
    if (kind === 15027) return homeAggregateClaimCount(state)
    if (kind === 13124) {
        const stars = journeyAbyssStars(tables, state, p[0], now, facts)
        return stars === null ? null : Number(stars >= p[1])
    }
    if (kind === 12092) return hasPermanentDormResident(tables, state) ? 1 : 0
    if (kind === 15042) return petTeamLevels(state, facts).filter((level) => level >= p[0]).length
    if (kind === 12070) return homeKiboProgressValue(tables, state, row.tokens, facts)
    if ([12212, 12275, 13005, 13036, 15033, 16018].includes(kind))
        return ornamentProgressValue(tables, state, row.tokens, facts)
    if (kind === 2007)
        return readDraftField(state, 'taskRecords')?.some((r) => r.task_id === p[0] && r.count > 0) ? 1 : 0
    if (kind === 12045) return taskNodeCompleted(state, p[0], p[1]) ? 1 : 0
    if (kind === 13002) {
        const inactive = inactiveMainHeroForms(tables, state)
        return heroes().filter((h) => !inactive.has(h.guid) && h.hero_lv >= p[0]).length
    }
    if (kind === 13006)
        return readDraftField(state.player, 'soulessence_infos').soulessences.filter((s) => s.id > 0 && s.lv >= p[1])
            .length
    if (kind === 13035) return permanentPets(state).filter((pet) => pet.lv >= p[1]).length
    if (kind === 12014)
        return (
            state.noviceCounters?.captures ??
            Object.values(readDraftField(state, 'petCaptureResults') ?? {}).filter((r) => r.guid && r.pet_id > 0).length
        )
    if (kind === 12046) return achievementStateValue(tables, state, row.tokens, facts)
    if (kind === 12229) return countHeroesAtFavorLevel(tables, state, p[0], facts)
    if (kind === 12235) return journeySoulWearValue(tables, state, row.tokens)
    if (kind === 15038) return journeyTeamSoulValue(tables, state, row.tokens)
    if (kind === 13104) return readDraftField(state, 'exploration')?.map_info?.find((r) => r.map_id === p[0])?.lv ?? 0
    if (kind === 13111) return journeyAbyssValue(tables, state, p[0])
    if (kind === 15017) return state.home?.level ?? 0
    if (kind === 12055) return heroRankProgressValue(tables, state, row.tokens)
    if (kind === 15045) return petStarSoulProgressValue(tables, state, row.tokens, facts)
    if (kind === 13039) return worldCollectionProgressValue(tables, state, row.tokens, facts)
    if (kind === 13008) return wildEggProgressValue(state, row.tokens)
    if (kind === 12016) return resourceBuildingProgressValue(tables, state, row.tokens, facts)
    if (kind === 12247) return workerAssignmentProgressValue(tables, state, row.tokens, facts)
    if (kind === 15010) return materialClearValue(tables, state, row.tokens, facts)
    if (kind === 15003) return homeOrderProgressValue(tables, state, row.tokens, facts)
    if (kind === 13099) return journeyHomeOrderValue(tables, state, row.tokens, facts)
    if (kind === 12062) return farmHarvestProgressValue(tables, state, row.tokens, facts)
    if ([12227, 12228].includes(kind)) return heroGiftProgressValue(state, row.tokens)
    if (kind === 15072) return forgeProgressValue(tables, state, row.tokens, facts)
    if (kind === 12018) return productionProgressValue(tables, state, row.tokens)
    if (kind === 12072) return worldChestsOpened(tables, state)
    if (row.guidedId) return guidedConditionValue(row.guidedId, state)
    // Shared evaluator accepts a table row, so journey and main quest do not
    // maintain competing building / cooking / shop / stock interpretations.
    return guidedConditionValue(0, state, undefined, { condition: row.condition })
}
function entrustFacts(model, state) {
    const records = readDraftField(state, 'entrust')?.records
    return new Map(
        model.sourceEntrustIds.map((id) => {
            const stars = records?.[id]?.entrust_star ?? 0
            ensure(uint(stars) && stars <= 3, 'Invalid journey commission star history', ErrorCode.GameConfig)
            return [id, stars]
        }),
    )
}
function activeTaskFacts(model, state) {
    const tasks = readDraftField(state, 'tasks') ?? []
    ensure(Array.isArray(tasks), 'Malformed active task list', ErrorCode.GameConfig)
    return new Set(tasks.filter((row) => model.sourceActiveTaskIds.includes(row.task_id)).map((row) => row.task_id))
}
function sourceFacts(model, state, now) {
    const completed = new Set()
    for (const record of readDraftField(state, 'taskRecords') ?? [])
        if (record.count > 0 && model.sourceTaskSet.has(record.task_id)) completed.add(record.task_id)
    const nodes = new Set()
    for (const [id, node] of model.sourceNodePairs)
        if (taskNodeFinishedCurrentAttempt(state, id, node)) nodes.add(id + ':' + node)
    const level = state.player.basic_info.lv,
        entrusts = entrustFacts(model, state),
        homeLevel = state.home?.level ?? 0,
        reputations = journeyReputationFacts(model, state),
        systems = model.systemFacts(state),
        activeTasks = activeTaskFacts(model, state),
        maps = model.mapFacts(state),
        times = model.timeFacts(now)
    ensure(uint(homeLevel), 'Malformed journey home level', ErrorCode.GameConfig)
    const key = [
        level,
        homeLevel,
        ...model.sourceReputationIds.map((id) => reputations.get(id)),
        ...model.sourceSystemIds.map((id) => Number(systems.get(id))),
        ...model.sourceTaskIds.map((id) => (completed.has(id) ? 1 : 0)),
        ...model.sourceNodePairs.map(([id, node]) => (nodes.has(id + ':' + node) ? 1 : 0)),
        ...model.sourceEntrustIds.map((id) => entrusts.get(id)),
        ...model.sourceActiveTaskIds.map((id) => Number(activeTasks.has(id))),
        ...model.sourceTimeIds.map((id) => Number(times.get(id))),
        ...(maps?.values() ?? []),
    ].join(',')
    return { completed, nodes, entrusts, level, homeLevel, reputations, systems, activeTasks, times, maps, key }
}
function syncKey(
    ledger,
    facts,
    trace = ledger.traceId,
    targetRevision = ledger.targetRevision,
    pointMask = ledger.pointMask,
) {
    return [
        facts.key,
        targetRevision,
        ledger.claimRevision,
        trace,
        pointMask,
        ledger.windowShow,
        ledger.unlockRevision,
    ].join('/')
}
function bump(ledger, field) {
    ensure(uint(ledger[field] + 1), 'Journey revision overflow', ErrorCode.JourneyTypeDateError)
    ledger[field]++
}
function evaluation(model, state, now, facts = sourceFacts(model, state, now)) {
    const ledger = journeyLedger(state),
        unlocked = new Map(),
        completed = new Map(),
        tabs = new Map()
    const pendingUnlock = new Set(),
        pendingComplete = new Set()
    // Keep the configured order and repeated condition IDs on the wire.
    // A numeric threshold can have nonzero progress before it opens.
    const value = ([kind, id, node]) => {
        if (kind === 2004) return facts.level
        if (kind === 15017) return facts.homeLevel
        if (kind === 61001) return facts.reputations.get(id) ?? 0
        if (kind === 12042) return Number(facts.systems.get(id) === true)
        if (kind === 2007) return Number(facts.completed.has(id))
        if (kind === 2008) return Number(facts.activeTasks.has(id))
        if (kind === 16075) return Number(facts.times.get(id) === true)
        if (kind === 2554) return facts.maps?.get(id + ':' + node) ?? 0
        if (kind === 12045) return Number(facts.nodes.has(id + ':' + node))
        if (kind === 13044) return uint(id) && id > 0 && uint(node) && node > 0 ? (facts.entrusts.get(id) ?? 0) : null
        if (kind === 12096) return Number(isComplete(id))
        if (kind === 12098) return Number(!!ledger.tasks[id]?.claimed)
        return null
    }
    const threshold = ([kind, id, node]) =>
        kind === 2004 || kind === 15017 ? id : kind === 61001 || kind === 13044 ? node : 1
    const rules = (list, capturedQuest) =>
        list.every((rule) => {
            if (rule[0] === 2008 && rule[1] === capturedQuest && facts.completed.has(capturedQuest)) return true
            const current = value(rule)
            return current != null && current >= threshold(rule)
        })
    const progress = (list) =>
        list.map((rule) => ({
            condition_id: rule[0],
            condition_val: Math.min(value(rule) ?? 0, threshold(rule) ?? 0),
        }))
    const tabUnlocked = (id) => {
        if (!tabs.has(id)) tabs.set(id, rules(model.tabById.get(id).unlockRules))
        return tabs.get(id)
    }
    const isUnlocked = (id) => {
        if (unlocked.has(id)) return unlocked.get(id)
        if (pendingUnlock.has(id)) return false
        const row = model.byTask.get(id)
        if (!row) return false
        const receipt = ledger.tasks[id]?.unlock_receipt
        if (receipt) {
            ensure(
                receipt.version === 1 &&
                    (receipt.origin === 'LOCAL' ||
                        (receipt.origin === 'capture' && uint(receipt.quest) && receipt.quest > 0)) &&
                    typeof receipt.condition === 'string' &&
                    uint(receipt.time),
                'Journey unlock receipt is malformed',
                ErrorCode.GameConfig,
            )
            if (receipt.condition === row.unlockCondition) {
                pendingUnlock.add(id)
                const value =
                    tabUnlocked(row.tabId) && (receipt.origin === 'LOCAL' || rules(row.unlockRules, receipt.quest))
                pendingUnlock.delete(id)
                unlocked.set(id, value)
                return value
            }
        }
        pendingUnlock.add(id)
        const value = tabUnlocked(row.tabId) && rules(row.unlockRules)
        pendingUnlock.delete(id)
        // GetTask is a current-task predicate, not an alias for task history.
        // Persist first observed eligibility for cards which gate on it so
        // completing/removing that task cannot revoke the card's reward path.
        // This is a LOCAL server receipt, never inferred from old completions.
        if (value && now !== undefined && row.unlockRules.some(([kind]) => kind === 2008)) {
            ledger.tasks[id] = {
                ...ledger.tasks[id],
                unlock_receipt: {
                    version: 1,
                    origin: 'LOCAL',
                    condition: row.unlockCondition,
                    time: now,
                },
            }
            bump(ledger, 'unlockRevision')
            requestProgressWrite(state, 'journey', 'tasks', [id])
        }
        unlocked.set(id, value)
        return value
    }
    const isComplete = (id) => {
        if (completed.has(id)) return completed.get(id)
        if (pendingComplete.has(id)) return false
        const row = model.byTask.get(id)
        if (!row) return false
        pendingComplete.add(id)
        const value =
            isUnlocked(id) &&
            row.ids.reduce((n, target) => n + (readDraftField(ledger, 'targets')[target]?.complete ? 1 : 0), 0) >=
                (row.needCompleteNum || row.ids.length)
        pendingComplete.delete(id)
        completed.set(id, value)
        return value
    }
    return { facts, tabUnlocked, isUnlocked, isComplete, progress, rules }
}
export function journeyUnlocked(model, state, task, now) {
    return evaluation(model, state, now).isUnlocked(task.id)
}
export function taskComplete(model, state, id, now) {
    return evaluation(model, state, now).isComplete(id)
}
// LOCAL 13110 counts new puzzle receipts while a card is unlocked.
// The first observation establishes the boundary for an old save or import.
function observePuzzleStages(tables, state, model, ledger, now, facts, changed) {
    const stages = model.byKind.get(puzzlePolicy.condition).filter((row) => row.supported && model.owner.has(row.id))
    if (!stages.length) return
    const total = petPuzzleJourneyProgressValue(tables, state, stages[0].tokens, facts)
    const previous = ledger.puzzleCountedThrough
    ensure(previous === undefined || uint(previous), 'Invalid journey puzzle cursor', ErrorCode.JourneyTargetDateError)
    if (previous !== undefined && previous >= total) return
    ledger.puzzleCountedThrough = total
    const source = sourceFacts(model, state, now)
    const targets = () => readDraftField(ledger, 'targets')
    const set = (row, value) => {
        writableRows(ledger, 'targets')[row.id] = { value, complete: value >= row.targetParam, claimed: false }
        changed.push(row.id)
    }
    if (previous === undefined) {
        const active = evaluation(model, state, now, source)
        for (const row of stages) {
            const saved = targets()[row.id]
            if (saved?.complete) continue
            // Older builds pre-counted even the hidden successors.
            if (!saved || (saved.value && !active.isUnlocked(model.owner.get(row.id)))) set(row, 0)
        }
        return
    }
    // One 9133 can finish several roots. Recheck eligibility only after
    // a threshold is crossed. The unlocking root is never counted twice.
    let left = total - previous
    while (left > 0) {
        const active = evaluation(model, state, now, source)
        const open = stages.filter((row) => !targets()[row.id]?.complete && active.isUnlocked(model.owner.get(row.id)))
        if (!open.length) break
        const increment = Math.min(left, ...open.map((row) => row.targetParam - (targets()[row.id]?.value ?? 0)))
        ensure(increment > 0, 'Invalid unfinished journey puzzle target', ErrorCode.JourneyTargetDateError)
        for (const row of open) set(row, (targets()[row.id]?.value ?? 0) + increment)
        left -= increment
    }
}
export function observeJourney(tables, state, kinds, now, facts = new Map()) {
    const model = journeyModel(tables),
        ledger = journeyLedger(state),
        previous = readDraftField(ledger, 'targets'),
        changed = []
    const rows =
        kinds instanceof Set
            ? [...kinds].map((id) => model.byTarget.get(id)).filter(Boolean)
            : kinds
              ? [...new Set(kinds)].flatMap((kind) => model.byKind.get(kind) ?? [])
              : model.targets
    let puzzles = false
    for (const row of rows) {
        const saved = readDraftField(ledger, 'targets')[row.id]
        if (saved)
            ensure(
                uint(saved.value) &&
                    saved.value <= row.targetParam &&
                    typeof saved.complete === 'boolean' &&
                    typeof saved.claimed === 'boolean' &&
                    (!saved.claimed || saved.complete),
                'Malformed journey target receipt',
                ErrorCode.JourneyTargetDateError,
            )
        if (row.tokens[0] === 15010 && saved)
            ensure(
                !saved.complete || saved.value === row.targetParam,
                'Material journey has an incomplete terminal receipt',
                ErrorCode.JourneyTargetDateError,
            )
        if (saved?.complete || !row.supported) continue
        if (puzzlePolicy.countOnlyAfterUnlock && row.tokens[0] === puzzlePolicy.condition) {
            puzzles = true
            continue
        }
        const raw = journeyValue(tables, state, row, facts, now)
        if (raw === null) continue
        ensure(uint(raw), 'Invalid journey condition value', ErrorCode.JourneyTargetDateError)
        const authoritativeResource = [
                12100, 12016, 12026, 12070, 12092, 12275, 13005, 13036, 13060, 13124, 15010, 15029, 15030, 15038, 15042,
                16038, 12247, 16074, 15033, 16018, 15044, 16042, 12240,
            ].includes(row.tokens[0]),
            value = authoritativeResource
                ? Math.min(row.targetParam, raw)
                : Math.max(saved?.value ?? 0, Math.min(row.targetParam, raw))
        if (!saved || value !== saved.value || (authoritativeResource && value >= row.targetParam && !saved.complete)) {
            writableRows(ledger, 'targets')[row.id] = { value, complete: value >= row.targetParam, claimed: false }
            changed.push(row.id)
        }
    }
    if (puzzles) observePuzzleStages(tables, state, model, ledger, now, facts, changed)
    if (changed.length) bump(ledger, 'targetRevision')
    if (kinds === undefined) ledger.observedSources = sourceRevisions(state, model, now)
    sealProgressRows(previous, readDraftField(ledger, 'targets'), changed)
    return changed
}
export function journeyPoints(model, state) {
    return claimedJourneyPoints(model.targets, readDraftField(journeyLedger(state), 'targets'))
}
export function claimedJourneyPoints(rows, targets) {
    return rows.reduce((n, r) => n + (targets?.[r.id]?.claimed ? r.completePoint : 0), 0)
}
function wireTarget(row, saved) {
    return {
        target_id: row.id,
        // An imported completed counter can display more than its goal.
        // Only the bounded ledger value is used for eligibility and points.
        target_progress: [{ condition_id: row.tokens[0], condition_val: saved?.reportedValue ?? saved?.value ?? 0 }],
        target_reward_status: saved?.claimed ? 2 : saved?.complete ? 1 : 0,
    }
}
function wireTask(row, resolver, ledger) {
    const unlocked = resolver.isUnlocked(row.id)
    return {
        task_id: row.id,
        task_progress: resolver.progress(row.unlockRules),
        task_is_unlock: unlocked,
        task_reward_status: ledger.tasks[row.id]?.claimed ? 2 : row.taskReward && resolver.isComplete(row.id) ? 1 : 0,
    }
}
export function journeySnapshot(tables, state, now, facts, { entry = false } = {}) {
    const model = journeyModel(tables),
        ledger = journeyLedger(state),
        targets = readDraftField(ledger, 'targets'),
        resolver = evaluation(model, state, now, facts)
    const visible = []
    const snapshot = {
        journey_group: model.tabs.map((row) => ({
            group_id: row.id,
            group_progress: resolver.progress(row.unlockRules),
            group_is_unlock: resolver.tabUnlocked(row.id),
        })),
        journey_task: model.tasks.map((row) => {
            const task = wireTask(row, resolver, ledger)
            if (task.task_is_unlock) visible.push(row.id)
            return task
        }),
        // Login initializes all task locks but only their currently visible
        // targets. A later unlock sends the accumulated values in the same sync.
        journey_target: (entry
            ? model.referencedTargets.filter((row) => resolver.isUnlocked(model.owner.get(row.id)))
            : model.referencedTargets
        ).map((row) => wireTarget(row, targets[row.id])),
        trace_id: ledger.traceId,
        ...(model.regularStage.length
            ? {
                  proposal_page: !resolver.rules(model.regularStage),
                  proposal_progress: resolver.progress(model.regularStage),
              }
            : {}),
        point_val: claimedJourneyPoints(model.targets, targets),
        reward_index: ledger.pointMask,
        window_show: ledger.windowShow,
        ...(ledger.specialItem ? { special_item: ledger.specialItem } : {}),
    }
    // Derived presentation baseline only. Login replaces it silently, and
    // neither reward eligibility nor the unlock rules consult this field.
    ledger.visibleTaskIds = visible.join(',')
    ledger.sourceSignature = syncKey(ledger, resolver.facts)
    return snapshot
}
export const journeyVisibility = (state) => readDraftField(readDraftBranch(state, 'journey'), 'visibleTaskIds')

// A single request may rebuild 11880 after a system unlock. Compare the
// final projection with the pre-transaction baseline, not intermediate views.
export function insertJourneyUnlock(game, packets, before, state) {
    const after = journeyVisibility(state)
    if (typeof before !== 'string' || !after || after === before) return
    const sync = game.protocol.byName.get('SCProtoJourneySync').id
    const at = packets.findLastIndex((p) => p.id === sync && !p.recipient && !p.audience)
    if (at < 0) return
    const previous = new Set(before.split(','))
    const sub_type = after
        .split(',')
        .filter((id) => !previous.has(id))
        .map(Number)
    if (sub_type.length) packets.splice(at, 0, game.packet('CSProtoTaskJourneyTypeUnlock', { sub_type }))
}
export function claimJourney(c, request) {
    const model = journeyModel(c.tables),
        ledger = journeyLedger(c.state),
        ids = request.u32s
    ensure(
        Array.isArray(ids) &&
            ids.length > 0 &&
            ids.length <= model.targets.length + model.tasks.length &&
            ids.every((id) => uint(id) && id > 0) &&
            new Set(ids).size === ids.length,
        'Invalid journey reward batch',
        ErrorCode.InvalidArgument,
    )
    observeJourney(c.tables, c.state, undefined, c.now)
    // PageStarJourney.ReqCurPanelReward (0602dbbd) batches the displayed
    // task IDs. All admission checks see the same pre-grant facts. Rebuild
    // them for publication after grants and 12098 receipts have changed.
    const eligible = evaluation(model, c.state, c.now)
    const claims = [],
        selectedTargets = new Set()
    const addTarget = (target, explicit) => {
        const saved = readDraftField(ledger, 'targets')[target.id]
        if (saved?.claimed || selectedTargets.has(target.id)) return
        if (!explicit && (!target.supported || !saved?.complete)) return
        ensure(target.supported, 'Journey condition event source not implemented', ErrorCode.FunctionClosed)
        ensure(saved?.complete, 'Journey reward requirements are incomplete', ErrorCode.JourneyContReward)
        selectedTargets.add(target.id)
        claims.push({ id: target.id, target, row: target })
    }
    for (const id of ids) {
        const target = model.byTarget.get(id),
            task = model.byTask.get(id)
        ensure(target || task, 'Unknown journey reward target', ErrorCode.JourneyConfError)
        const owner = task ?? model.byTask.get(model.owner.get(id))
        ensure(owner, 'Journey target is not referenced by an active task', ErrorCode.JourneyConfError)
        ensure(eligible.isUnlocked(owner.id), 'Journey stage is locked', ErrorCode.JourneyTypeLock)
        if (target) {
            // Retain explicitly addressed target compatibility as well.
            addTarget(target, true)
            continue
        }
        // An incomplete card can still have individual ready targets.
        for (const targetId of task.ids) addTarget(model.byTarget.get(targetId), false)
        if (!ledger.tasks[id]?.claimed && eligible.isComplete(id)) claims.push({ id, target: null, row: task })
    }
    const rewards = grantRewards(
        c.tables,
        c.state,
        claims.flatMap(({ row, target }) => parseRewards(target ? row.reward : row.taskReward)),
    )
    const previousTargets = readDraftField(ledger, 'targets'),
        targetIds = claims.filter(({ target }) => target).map(({ id }) => id),
        targets = targetIds.length ? writableRows(ledger, 'targets') : previousTargets
    for (const { id, target } of claims) {
        if (target) targets[id] = { ...targets[id], claimed: true }
        else ledger.tasks[id] = { ...ledger.tasks[id], complete: true, claimed: true }
    }
    sealProgressRows(previousTargets, targets, targetIds)
    if (claims.length) bump(ledger, 'claimRevision')
    publishJourney(c)
    return { rewards, ...(rewards.length ? { src: rewardSource(c.tables, 'journeyTaskReward') } : {}) }
}
const dirtyKinds = [
    [/FieldPlant/, [12058]],
    [/KiboDuel/, [12100, 13071, 15071, 15070]],
    [/OculusSubmit/, [16042]],
    [/Gift/, [12227, 12228]],
    [/Task|Story/, [2007, 12045]],
    [
        /Hero|Soul|Ornament|Equip|Trial|Group|Wear/,
        [12055, 12212, 12229, 12235, 12275, 13002, 13005, 13006, 13036, 15038, 15042, 15033, 16018],
    ],
    [/Pet|Catch|Hatch|Egg/, [11002, 12014, 12026, 12040, 12046, 13035, 15042, 15045, 12247]],
    [
        /Home|Build|Crop|Plant|Cook|Product|Ranch|Collection|Shop|Exchange|Item|GM|Playable|Entrust|Dungeon|WorldMapExplore/,
        [...shared, 12018, 12092, 15017, 15027, 13104, 13039, 12016, 15072, 15010, 12247],
    ],
]
function sourceRevisions(state, model, now) {
    // Revisions only. Opening a ledger here would copy it for every request.
    const saved = (field) => readDraftField(state, field),
        farmHarvest = readDraftField(state.home, 'farmHarvestProgress')
    const sources = {
        npcDuelConditions: npcDuelConditionFacts(state).revision,
        treePlant: treePlantRevision(state),
        levelUpSuccess: levelUpSuccessFacts(state).revision,
        petFruitUse: petFruitUseFacts(state).revision,
        mutationChoice: mutationChoiceRevision(state),
        heroPhoto: heroPhotoRevision(state),
        crisisClears: crisisRevision(state),
        // Full typed root validation belongs to evaluation after a real revision
        // change, not a scan of every historical puzzle on stable requests.
        petPuzzle: saved('petPuzzleProgress')?.revision ?? 0,
        captureTalent: readDraftField(state, 'captureTalentProgress')?.revision ?? 0,
        pet: state.petRevision ?? 0,
        home: state.homeRevision ?? 0,
        chest: saved('worldChestHistory')?.total ?? 0,
        reputation: state.reputationRevision ?? 0,
        forge: forgeProgressRevision(state),
        material: materialClearRevision(state),
        gift: heroGiftProgressFacts(state).revision,
        orders: saved('homeExchange')?.completedOrders ?? 0,
        farmHarvest: farmHarvest === undefined ? 0 : farmHarvest?.revision,
        hatch: saved('hatchSuccessProgress')?.revision ?? 0,
        ornament: state.ornamentRevision ?? 0,
        enhancement: saved('ornamentEnhanceProgress')?.revision ?? 0,
        homeAggregate: saved('homeAggregateClaimProgress')?.revision ?? 0,
        shopPurchase: shopPurchaseRevision(state),
        spending: resourceSpendingRevision(state),
        worldBossKill: worldBossKillRevision(state),
        wildEggPickup: wildEggProgressRevision(state),
        playableCompletion: playableCompletionRevision(state),
    }
    ensure(
        Object.values(sources).every((n) => Number.isSafeInteger(n) && n >= 0),
        'Invalid journey source revision',
        ErrorCode.GameConfig,
    )
    // Keep the same signatures for non-combat producers and reloaded saves.
    return {
        ...sources,
        petFormation: petTeamSelection(state).signature,
        heroFormation: journeyTeamSoulSignature(state),
        worldPoints: model.worldPointSignature(state),
        duelAreaLevels: model.duelAreaSignature(state),
        astraxiomLevels: model.astraxiomLevelSignature(state),
        duelTeaching: model.duelTeachingSignature(state),
        homeSaleIncome: homeSaleIncomeSignature(state),
        systems: [...model.systemFacts(state)].map(([id, open]) => `${id}:${Number(open)}`).join(','),
        entrust: [...entrustFacts(model, state)].map(([id, stars]) => `${id}:${stars}`).join(','),
        abyss: model.abyssSignature(state),
        abyssStars: model.abyssStarSignature(state, now),
        activeTasks: [...activeTaskFacts(model, state)].sort((a, b) => a - b).join(','),
        conditionTimes: [...model.timeFacts(now)].map(([id, open]) => `${id}:${Number(open)}`).join(','),
        mapUnlocks: [...(model.mapFacts(state)?.values() ?? [])].join(','),
    }
}
// Requests whose name alone makes notifyJourney() look at some targets.
export const journeyNamed = (name) => /Journey|GM/.test(name) || dirtyKinds.some(([pattern]) => pattern.test(name))
// Everything in sourceRevisions() that changes with time alone.
export function journeyPeriod(tables, now) {
    const times = [...journeyModel(tables).timeFacts(now).values()]
    return `${activeAbyssRotation(abyssTables(tables), now)?.id}:${times.map(Number).join('')}`
}
function publishTraceOnly(c, model, ledger) {
    const facts = sourceFacts(model, c.state, c.now)
    if (ledger.sourceSignature !== syncKey(ledger, facts, c.previousJourneyTrace)) return false
    c.stageProjection?.('journey.facts', facts)
    if (ledger.traceId !== c.previousJourneyTrace) {
        // ReceiveJourneySync checks proto2 presence, including explicit zero on cancel.
        c.pushBefore('SCProtoJourneySync', { trace_id: ledger.traceId })
        // The observer reads a projection. Update the writable header only.
        journeyLedger(c.state).sourceSignature = syncKey(ledger, facts)
    }
    return true
}
// `seen` keeps what a first, read-only attempt at the same check has computed.
export function notifyJourney(c, protocolName, favorChanged = false, seen = {}) {
    const model = journeyModel(c.tables)
    let changed
    const saved = readDraftField(c.state, 'journey'),
        fresh = !saved
    const ledger =
            saved?.targetRevision !== undefined && saved?.claimRevision !== undefined
                ? checkedJourneyLedger(saved)
                : journeyLedger(c.state),
        revisions = (seen.revisions ??= sourceRevisions(c.state, model, c.now))
    if (fresh) observeJourney(c.tables, c.state, undefined, c.now)
    else {
        const kinds = dirtyKinds.filter(([pattern]) => pattern.test(protocolName)).flatMap(([, kinds]) => kinds)
        if (favorChanged) kinds.push(12229)
        // Rewards and automatic settlements can change a domain under another
        // request name. Observe its real revision, not just the packet's label.
        if (ledger.observedSources?.pet !== revisions.pet)
            kinds.push(12014, 12026, 12040, 12046, 13035, 15042, 15045, 12247, 15044)
        if (ledger.observedSources?.petFormation !== revisions.petFormation) kinds.push(15042)
        if (ledger.observedSources?.heroFormation !== revisions.heroFormation) kinds.push(15038)
        if (ledger.observedSources?.worldPoints !== revisions.worldPoints) kinds.push(15029, 16038)
        if (ledger.observedSources?.duelAreaLevels !== revisions.duelAreaLevels) kinds.push(12100)
        if (ledger.observedSources?.npcDuelConditions !== revisions.npcDuelConditions) kinds.push(13071, 15071)
        if (ledger.observedSources?.astraxiomLevels !== revisions.astraxiomLevels) kinds.push(16042)
        if (ledger.observedSources?.duelTeaching !== revisions.duelTeaching) kinds.push(15070)
        if (ledger.observedSources?.homeSaleIncome !== revisions.homeSaleIncome) kinds.push(16074)
        if (ledger.observedSources?.systems !== revisions.systems) kinds.push(12042)
        if (ledger.observedSources?.home !== revisions.home)
            kinds.push(...shared, 12018, 12092, 15017, 13104, 13039, 12016, 12247)
        // Observe the authoritative aggregate, including claims under another
        // request name. Stable callbacks neither scan objects nor serialize state.
        if (ledger.observedSources?.chest !== revisions.chest) kinds.push(12072)
        if (ledger.observedSources?.entrust !== revisions.entrust) kinds.push(13044)
        if (ledger.observedSources?.reputation !== revisions.reputation) kinds.push(61001)
        if (ledger.observedSources?.abyss !== revisions.abyss) kinds.push(13111)
        if (ledger.observedSources?.abyssStars !== revisions.abyssStars) kinds.push(13124)
        if (ledger.observedSources?.forge !== revisions.forge) kinds.push(15072)
        if (ledger.observedSources?.material !== revisions.material) kinds.push(15010)
        if (ledger.observedSources?.orders !== revisions.orders) kinds.push(15003, 13099)
        if (ledger.observedSources?.farmHarvest !== revisions.farmHarvest) kinds.push(12062)
        if (ledger.observedSources?.treePlant !== revisions.treePlant) kinds.push(12058)
        if (ledger.observedSources?.hatch !== revisions.hatch) kinds.push(11002)
        if (ledger.observedSources?.ornament !== revisions.ornament)
            kinds.push(12212, 12275, 13005, 13036, 15033, 16018)
        if (ledger.observedSources?.enhancement !== revisions.enhancement) kinds.push(12212)
        if (ledger.observedSources?.homeAggregate !== revisions.homeAggregate) kinds.push(15027)
        if (ledger.observedSources?.shopPurchase !== revisions.shopPurchase) kinds.push(12061)
        if (ledger.observedSources?.spending !== revisions.spending) kinds.push(15012)
        if (ledger.observedSources?.worldBossKill !== revisions.worldBossKill) kinds.push(15049)
        if (ledger.observedSources?.wildEggPickup !== revisions.wildEggPickup) kinds.push(13008)
        if (ledger.observedSources?.playableCompletion !== revisions.playableCompletion) kinds.push(13060, 15030)
        if (ledger.observedSources?.gift !== revisions.gift) kinds.push(12227, 12228)
        if (ledger.observedSources?.levelUpSuccess !== revisions.levelUpSuccess) kinds.push(15000, 15001)
        if (ledger.observedSources?.petFruitUse !== revisions.petFruitUse) kinds.push(16016, 2503)
        if (ledger.observedSources?.mutationChoice !== revisions.mutationChoice) kinds.push(12240)
        if (ledger.observedSources?.heroPhoto !== revisions.heroPhoto) kinds.push(16073)
        if (ledger.observedSources?.crisisClears !== revisions.crisisClears) kinds.push(12253)
        if (ledger.observedSources?.petPuzzle !== revisions.petPuzzle) kinds.push(13110)
        if (ledger.observedSources?.captureTalent !== revisions.captureTalent) kinds.push(15040)
        const unlockChanged =
            ledger.observedSources?.mapUnlocks !== revisions.mapUnlocks ||
            ledger.observedSources?.activeTasks !== revisions.activeTasks ||
            ledger.observedSources?.conditionTimes !== revisions.conditionTimes
        if (!kinds.length && !unlockChanged) {
            if (!/Journey/.test(protocolName)) return
            if (
                protocolName === 'CSProtoJourneyClientTrace' &&
                c.previousJourneyTrace !== undefined &&
                publishTraceOnly(c, model, ledger)
            )
                return
        }
        changed = observeJourney(
            c.tables,
            c.state,
            /Journey|GM/.test(protocolName) ? model.supportedKinds : kinds,
            c.now,
        )
    }
    // Lifetime migration may initialize the chest aggregate during evaluation.
    const current = journeyLedger(c.state)
    current.observedSources = sourceRevisions(c.state, model, c.now)
    const facts = sourceFacts(model, c.state, c.now)
    c.stageProjection?.('journey.facts', facts)
    if (current.sourceSignature === syncKey(current, facts)) return
    publishJourney(c, facts, changed)
}

export function notifyBattleJourney(
    c,
    { favorChanged, bossChanged, crisisChanged, materialChanged, entrustChanged, abyssChanged },
) {
    // One combat settlement may advance several targets. Own the borrowed
    // ledger once and publish the combined delta after observing all of them.
    const kinds = []
    if (c.battleHeroLevelChanged) kinds.push(15000)
    if (bossChanged) kinds.push(15049)
    if (favorChanged) kinds.push(12229)
    if (crisisChanged) kinds.push(12253)
    if (materialChanged) kinds.push(15010)
    if (entrustChanged) kinds.push(13044)
    if (abyssChanged) kinds.push(13111, 13124)
    const values = new Map()
    const changed = observeRows(c.state, 'journey', 'targets', () =>
        observeJourney(c.tables, c.state, kinds, c.now, values),
    )
    // A main commission can also open a task directly via its unlock rule.
    // Do not claim to have observed unrelated domains in this combat draft.
    const model = journeyModel(c.tables)
    const facts = entrustChanged ? sourceFacts(model, c.state, c.now) : undefined
    if (changed.length || entrustChanged) publishJourney(c, facts, changed)
    if (!crisisChanged && !materialChanged && !entrustChanged && !abyssChanged) return
    const ledger = journeyLedger(c.state)
    const observed = { ...ledger.observedSources }
    if (crisisChanged) observed.crisisClears = crisisRevision(c.state)
    if (materialChanged) observed.material = materialClearRevision(c.state)
    if (entrustChanged) observed.entrust = [...facts.entrusts].map(([id, stars]) => `${id}:${stars}`).join(',')
    if (abyssChanged) {
        observed.abyss = model.abyssSignature(c.state)
        observed.abyssStars = model.abyssStarSignature(c.state, c.now, values)
    }
    ledger.observedSources = observed
}
// A single observed target revision can also unlock a chain of 12096
// successors. Include progress earned before each card first became visible.
function targetDelta(model, ledger, changed, c, facts) {
    const targets = readDraftField(ledger, 'targets')
    const ids = new Set(),
        affected = new Set()
    for (const id of changed) {
        const owner = model.owner.get(id)
        if (owner === undefined) continue
        ids.add(id)
        if (!targets[id]?.complete) continue
        if (model.fullOnCompletion) return
        if (model.completionChildren.has(owner) || model.byTask.get(owner).taskReward) affected.add(owner)
    }
    if (!ids.size) return
    const delta = { trace_id: ledger.traceId }
    if (affected.size) {
        if (typeof ledger.visibleTaskIds !== 'string') return
        const visible = new Set(ledger.visibleTaskIds.split(',').filter(Boolean).map(Number))
        const resolver = evaluation(model, c.state, c.now, facts)
        const revision = ledger.unlockRevision
        const tasks = []
        // Set iteration visits newly added children once, including when a
        // child already had enough target progress to unlock its own children.
        for (const id of affected) {
            const row = model.byTask.get(id)
            const task = wireTask(row, resolver, ledger)
            tasks.push(task)
            if (task.task_is_unlock && !visible.has(id)) {
                visible.add(id)
                for (const target of row.ids) ids.add(target)
            } else if (!task.task_is_unlock && visible.has(id)) return
            if (resolver.isComplete(id)) for (const child of model.completionChildren.get(id) ?? []) affected.add(child)
        }
        if (ledger.unlockRevision !== revision) return
        ledger.visibleTaskIds = model.tasks
            .filter((row) => visible.has(row.id))
            .map((row) => row.id)
            .join(',')
        delta.journey_task = tasks
    }
    delta.journey_target = Array.from(ids, (id) => wireTarget(model.byTarget.get(id), targets[id]))
    return delta
}
// JourneyStore.RefreshJourney (0601baf3) merges task rows by ID and
// reads pointVal, rewardIndex and specialItem independently. Only send
// a reward delta when the client already has every other current field.
export function publishJourneyPointClaim(c, previousMask, points) {
    const ledger = journeyLedger(c.state)
    const facts = sourceFacts(journeyModel(c.tables), c.state, c.now)
    if (ledger.sourceSignature !== syncKey(ledger, facts, ledger.traceId, ledger.targetRevision, previousMask))
        return publishJourney(c, facts)
    c.stageProjection?.('journey.facts', facts)
    if (ledger.pointMask === previousMask) return
    c.pushBefore('SCProtoJourneySync', {
        trace_id: ledger.traceId,
        reward_index: ledger.pointMask,
        point_val: points,
        ...(ledger.specialItem ? { special_item: ledger.specialItem } : {}),
    })
    ledger.sourceSignature = syncKey(ledger, facts)
}
export function publishJourney(c, facts = sourceFacts(journeyModel(c.tables), c.state, c.now), changed) {
    const ledger = journeyLedger(c.state)
    c.stageProjection?.('journey.facts', facts)
    const key = syncKey(ledger, facts)
    if (ledger.sourceSignature === key) return
    if (
        changed?.length &&
        ledger.sourceSignature === syncKey(ledger, facts, ledger.traceId, ledger.targetRevision - 1)
    ) {
        const delta = targetDelta(journeyModel(c.tables), ledger, changed, c, facts)
        if (delta) {
            c.pushBefore('SCProtoJourneySync', delta)
            ledger.sourceSignature = key
            return
        }
    }
    c.pushBefore('SCProtoJourneySync', journeySnapshot(c.tables, c.state, c.now, facts))
}
export function selectedJourneySnapshot(c, facts = c.readProjection?.('journey.facts')) {
    facts ??= sourceFacts(journeyModel(c.tables), c.state, c.now)
    const snapshot = journeySnapshot(c.tables, c.state, c.now, facts)
    c.stageProjection?.('journey.facts', facts)
    return snapshot
}

export function notifyJourneySystemUnlock(c, ids) {
    if (!ids.length) return
    const model = journeyModel(c.tables)
    if (!ids.some((id) => model.sourceSystemIds.includes(id))) return
    // Combat and tick drafts may still borrow the published journey. Both
    // observation and packet construction update its ledger before SQL commits.
    if (c.state.journey) c.state.journey = structuredClone(c.state.journey)
    notifyJourney(c, 'SystemUnlock')
}
