import { ErrorCode } from './error-codes.js'
import {
    observeRows,
    writableRows,
    trackedRows,
    readDraftField,
    pendingAchievementSources,
    acceptAchievementSources,
    sealProgressRows,
    recordObservedLedger,
} from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { captureAdjustment } from './achievement-capture-progress.js'
import { compileCurrentFinishCondition, currentFinishEvaluator } from './finish-condition-service.js'
import {
    ordinaryAchievementSources,
    entryAchievementSources,
    checkAchievementWrites,
    hasAchievementWriteTracking,
} from './achievement-write-sources.js'

// Compile static policy once per Tables instance. Only condition values and
// receipt validity depend on the player or clock.
const verifiedSources = new Set([
    'chat-behavior',
    'chat-special-meme',
    'friend-acquisition',
    'youyou-heavy-hit',
    'starborn-copy',
    'birthday-mail',
    'weekly-clears',
    'duel-victories',
    'capture-specific',
    'capture-probability',
    'hero-skill-use',
    'character-skill',
    'peipei-release',
    'morwyn-consume',
    'character-summon-damage',
    'lumi-damage',
    'xiangzi-summon-damage',
    'character-heal',
    'terara-heal',
    'xiaoyu-buff',
    'nono-break',
    'abby-break',
    'boss-rage',
    'pengpeng-hit',
    'mitty-spawn',
    'metsa-pickup',
    'faridah-pursuit',
    'lily-guard',
    'maple-second-stage',
    'hero-skill-kill',
    'boss-break-kill',
    'boss-low-hp',
    'pet-combat-species',
    'npc-end-alive',
    'npc-single-kibo-kill',
    'overlimit-damage',
    'home-precise-station',
    'npc-first-element',
    'player-damage-total',
    'pet-signature-window',
    'player-combo',
    'player-damage-peak',
    'parry-success',
    'pet-signature-use',
    'pet-defeat',
    'wild-defeat',
    'pet-puzzle-elements',
    'world-material-collection',
    'dorm',
    'ui-event',
    'crisis',
    'potential-training',
    'capture-card-event',
    'npc-roster',
    'npc-weather',
    'starter-formation',
])
const verifiedKinds = new Set([
    15090, 12275, 13008, 13086, 13089, 15033, 15034, 16018, 15044, 15026, 15040, 15013, 16042, 16014, 15092, 16021,
])
function terminalReceiptMessage(rule) {
    if (!rule.supported) return null
    const loginRule = [15048, 20003].includes(rule.tokens?.[0])
    const materialRule = rule.tokens?.[0] === 15010
    const heroCountRule = rule.tokens?.[0] === 12036
    const reclamationRule = rule.sourceKey === 'reclaimed-fields'
    const puzzleRule = rule.tokens?.[0] === 12048
    const homeCurrencyRule = rule.tokens?.[0] === 12029
    const pointRule = [15029, 16038].includes(rule.tokens?.[0])
    const playableStar = rule.tokens?.[0] === 15030
    const scenePlayables = rule.tokens?.[0] === 15031
    const maximumPriceSale = rule.sourceKey === 'max-price-sale'
    const homeShopPrice = rule.sourceKey === 'home-shop-unit-price'
    const collectionRestore = rule.sourceKey === 'world-collection-restore'
    const toolCollection = rule.sourceKey === 'tool-collection'

    if (homeCurrencyRule) return 'Home currency achievement has no valid terminal receipt'
    if (pointRule || playableStar || scenePlayables)
        return 'World point or playable achievement has no complete terminal receipt'
    if (maximumPriceSale) return 'Maximum-price sale achievement has no complete terminal receipt'
    if (homeShopPrice) return 'Home shop price achievement has no complete terminal receipt'
    if (collectionRestore) return 'Collection restore achievement has no complete terminal receipt'
    if (toolCollection) return 'Tool collection achievement has no complete terminal receipt'
    if (puzzleRule) return 'Pet puzzle achievement has no valid terminal receipt'
    if (reclamationRule) return 'Reclamation achievement has no valid terminal receipt'
    if (heroCountRule) return 'Owned hero achievement has no valid terminal receipt'
    if (materialRule) return 'Material achievement has no complete terminal receipt'
    if (loginRule) return 'Login achievement has no valid terminal receipt'
    if (
        verifiedSources.has(rule.sourceKey) ||
        verifiedKinds.has(rule.tokens?.[0]) ||
        rule.shopPurchaseAlternative ||
        rule.shopClearAlternative ||
        rule.cultivation ||
        rule.readingScalar ||
        rule.conditionProgram.ast.type !== 'leaf' ||
        rule.bossScalar ||
        rule.bossCompound ||
        rule.playableCompound
    )
        return 'Verified achievement has no complete terminal receipt'
    return null
}
function projectFromSource(rule) {
    return (
        Boolean(rule.terminalMessage) ||
        (rule.supported &&
            ([
                'capture-talent',
                'mount-no-food',
                'ruby-consume',
                'cathbelle-release',
                'peipei-release',
                'morwyn-consume',
            ].includes(rule.sourceKey) ||
                [13036, 15039, 15081, 13093, 16020, 15043, 13005, 15041].includes(rule.tokens?.[0])))
    )
}

const catalogues = new WeakMap()
export function achievementCatalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const rows = tables.get('achievement'),
        groups = tables.get('achievement_group')
    const byId = new Map(),
        rowOrder = new Map(),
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
        rowOrder.set(row.id, rowOrder.size)
        const conditionProgram = compileCurrentFinishCondition(tables, row.finishCondition, {
            scope: 'achievement',
            target: row.param,
        })
        const tokens = conditionProgram.ast?.type === 'leaf' ? conditionProgram.ast.tokens : null
        const chain = (row.nextAchi_id ?? row.nextAchi ?? 0) !== 0 || row.firstAchi !== row.id
        const supported = !chain && conditionProgram.supported
        const kind = tokens?.[0],
            leaves = conditionProgram.leaves?.map((leaf) => leaf.tokens) ?? []
        const homogeneous = (id) => supported && !tokens && leaves.length > 0 && leaves.every((t) => t[0] === id)
        const readingScalar = supported && !!tokens && [13064, 15032].includes(kind)
        const bossScalar = supported && kind === 15049
        const bossCompound = homogeneous(15049) ? { leaves } : null
        const playableCompound = homogeneous(13060) ? { leaves } : null
        const shopPurchaseAlternative = homogeneous(12013) ? { shops: leaves.map((t) => t[1]) } : null
        const shopClearAlternative = homogeneous(15018)
            ? { shops: leaves.map((t) => t[1]), definitions: conditionProgram.leaves.map((l) => l.definition) }
            : null
        const cultivation =
            supported && conditionProgram.leaves.every((l) => l.sourceKey === 'cultivation')
                ? {
                      leaves: conditionProgram.leaves.map((l) => l.definition),
                      alternative: conditionProgram.ast.type === 'or',
                  }
                : null
        rules.set(row.id, {
            tokens,
            supported,
            sourceKey: supported && tokens ? conditionProgram.leaves[0].sourceKey : null,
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
    const bySource = new Map()
    for (const [id, rule] of rules) {
        rule.terminalMessage = terminalReceiptMessage(rule)
        rule.authoritative = projectFromSource(rule)
        if (!rule.supported) continue
        for (const leaf of rule.conditionProgram.leaves) {
            for (const key of [leaf.sourceKey, ...(leaf.notificationSources ?? [])]) {
                if (!bySource.has(key)) bySource.set(key, new Set())
                bySource.get(key).add(id)
            }
        }
    }
    const model = { rows, byId, rowOrder, groups, rules, bySource }
    catalogues.set(tables, model)
    return model
}

export function achievementLedger(state) {
    const ledger = (state.achievements ??= { entries: {}, lastAwardPoint: 0 })
    return checkedLedger(ledger)
}
function checkedLedger(ledger) {
    ensure(
        ledger &&
            typeof ledger === 'object' &&
            readDraftField(ledger, 'entries') &&
            !Array.isArray(readDraftField(ledger, 'entries')) &&
            Number.isSafeInteger(ledger.lastAwardPoint) &&
            ledger.lastAwardPoint >= 0,
        'Malformed achievement ledger',
        ErrorCode.GameConfig,
    )
    return ledger
}

function observationRows(model, selection) {
    if (!(selection instanceof Set) || selection.size >= model.rows.length) return model.rows
    if (selection.size > model.rows.length / 4) return model.rows.filter((row) => selection.has(row.id))
    // Do not cache a mutable caller Set. Retain catalogue order, including
    // callers whose selected IDs arrive in reverse or contain unknown IDs.
    return [...selection]
        .map((id) => model.byId.get(id))
        .filter(Boolean)
        .sort((a, b) => model.rowOrder.get(a.id) - model.rowOrder.get(b.id))
}

export function observeAchievements(tables, state, now, selection, deadlines, newlyFinished) {
    ensure(Number.isFinite(now) && now > 0, 'Invalid achievement clock', ErrorCode.GameConfig)
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state),
        previous = readDraftField(ledger, 'entries'),
        changed = []
    const schedule = deadlines && ((key, at) => deadlines.set(key, Math.min(deadlines.get(key) ?? Infinity, at)))
    const evaluate = currentFinishEvaluator({ tables, state, now, schedule }, 'achievement')
    for (const row of observationRows(model, selection)) {
        if (selection && !selection.has(row.id)) continue
        const saved = readDraftField(ledger, 'entries')[row.id]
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
        if (saved && rule.terminalMessage)
            ensure(
                (!saved.claimed || saved.finishTime > 0) && (!saved.finishTime || saved.value === row.param),
                rule.terminalMessage,
                ErrorCode.GameConfig,
            )
        const adjust =
            saved?.capture && rule.supported && !saved.finishTime
                ? captureAdjustment(row, rule.conditionProgram, saved, state)
                : undefined
        const projection = rule.conditionProgram?.projection
        const alternatives = projection === 'any-count-vector'
        if (alternatives || projection === 'all-one-vector') {
            if (saved?.leafCounts !== undefined)
                ensure(
                    Array.isArray(saved.leafCounts) &&
                        saved.leafCounts.length === rule.conditionProgram.leaves.length &&
                        saved.leafCounts.every(
                            (n) => Number.isSafeInteger(n) && n >= 0 && n <= (alternatives ? row.param : 1),
                        ),
                    'Invalid verified achievement leaf progress shape',
                    ErrorCode.GameConfig,
                )
            // The first winning OR branch freezes its siblings' progress.
            if (!rule.supported || (saved?.finishTime && (alternatives || saved.capture))) continue
            const evaluated = evaluate(rule.conditionProgram, adjust)
            const leafCounts = evaluated.counts
            if (!leafCounts && !(alternatives && evaluated.complete === true)) continue
            const sameCounts = leafCounts && saved?.leafCounts?.every((v, i) => v === leafCounts[i])
            if (saved?.finishTime) {
                // Preserve an existing terminal/import receipt, but never turn
                // its scalar value into invented leaves or source records.
                if (!sameCounts) {
                    writableRows(ledger, 'entries')[row.id] = { ...saved, leafCounts }
                    changed.push(row.id)
                }
                continue
            }
            const value = evaluated.value,
                complete = evaluated.complete === true
            // A legacy unfinished receipt can already have the same full
            // progress. Real owned leaves must still create its terminal time.
            if ((!value && !saved) || (value === saved?.value && sameCounts && !complete)) continue
            writableRows(ledger, 'entries')[row.id] = {
                value,
                ...(leafCounts && { leafCounts }),
                ...(adjust && (!complete || !alternatives) && { capture: saved.capture }),
                finishTime: complete ? Math.floor(now) : 0,
                claimed: false,
            }
            changed.push(row.id)
            if (complete) newlyFinished?.push(row.id)
            continue
        }
        if (saved?.finishTime || !rule.supported) continue
        const evaluated = evaluate(rule.conditionProgram, adjust)
        const raw = evaluated.value
        if (raw === null) continue
        ensure(Number.isSafeInteger(raw) && raw >= 0, 'Invalid achievement progress', ErrorCode.GameConfig)
        const value = rule.authoritative
            ? Math.min(row.param, raw)
            : Math.max(saved?.value ?? 0, Math.min(row.param, raw))
        if ((!value && !saved) || (value === saved?.value && evaluated.complete !== true)) continue
        // The completing combo can overshoot the threshold. Keep the
        // visible result without changing the capped qualification value.
        const completedPeak =
            rule.sourceKey === 'player-combo' &&
            evaluated.complete === true &&
            evaluated.rawValue > value &&
            evaluated.rawValue <= 0x7fffffff
        writableRows(ledger, 'entries')[row.id] = {
            value,
            ...(completedPeak && { leafCounts: [evaluated.rawValue] }),
            ...(adjust && !evaluated.complete && { capture: saved.capture }),
            finishTime: evaluated.complete === true ? Math.floor(now) : 0,
            claimed: false,
        }
        changed.push(row.id)
        if (evaluated.complete === true) newlyFinished?.push(row.id)
    }
    const entries = readDraftField(ledger, 'entries')
    sealProgressRows(previous, entries, changed)
    if (changed.length) recordObservedLedger(previous, entries)
    return changed
}

// Display evidence only. The client converts the unsigned protocol
// counts to Int32. Never infer ownership, rewards or source events here.
export function completedAchievementCounts(rule, counts) {
    if (!Array.isArray(counts) || rule.chain) return false
    const program = rule.conditionProgram
    if (program.ast?.type === 'leaf')
        return counts.length === 1 && Number.isInteger(counts[0]) && counts[0] >= 0 && counts[0] <= 0x7fffffff
    return (
        program.projection === 'any-count-vector' &&
        counts.length === program.leaves.length &&
        counts.every((n) => Number.isInteger(n) && n >= 0 && n <= program.target) &&
        counts.includes(program.target)
    )
}

function wireAchievement(model, ledger, id) {
    const saved = readDraftField(ledger, 'entries')[id]
    const rule = model.rules.get(id)
    const program = rule.conditionProgram
    let count = []
    if (saved?.finishTime && completedAchievementCounts(rule, saved.leafCounts)) count = saved.leafCounts
    else if (rule.supported) {
        // Legacy completed OR receipts know the aggregate but not which
        // alternative won. Keep their scalar until genuine leaf data exists.
        const vector =
            program.projection === 'all-one-vector' ||
            (program.projection === 'any-count-vector' && (!saved?.value || saved.leafCounts))
        count = vector ? (saved?.leafCounts ?? program.leaves.map(() => 0)) : [saved?.value ?? 0]
    }
    const finish = String(saved?.finishTime ?? 0)
    const standalone = !!saved?.finishTime && !rule.chain
    return {
        id,
        achievement_id: id,
        count,
        finish_time: finish,
        is_reward: !!saved?.claimed || (standalone && model.byId.get(id).reward === ''),
        sub_ach_id: standalone ? [id] : [],
        sub_ach_fini_time: standalone ? [finish] : [],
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

function publishAchievementChanges(c, selection, newlyFinished) {
    // Current AchievementStore.RspSyncAchievementTip0601b6ed enqueues
    // achievement_flyMsg only for9901. Supply the updated9900 data first.
    c.pushBefore('CSProtoAchievementSync', buildSnapshot(c.tables, c.state, selection))
    for (const id of new Set(newlyFinished)) c.pushBefore('CSProtoAchievementFinishNotice', { id })
}

// The client merges 9900 by ID, but reads the claimed point threshold
// even when no achievement changed. Keep full snapshots for login.
export function notifyAchievementPointClaim(c, changed, newlyFinished) {
    if (!notifyAchievements(c, changed, false, newlyFinished)) publishAchievementChanges(c, [], [])
}

export function achievementSnapshot(tables, state, now, selection, entry = false) {
    const deadlines = entry ? new Map() : undefined
    observeAchievements(tables, state, now, undefined, deadlines)
    // Only the transaction's private state holds this hint until Store publishes
    // the successful entry. Reward snapshots and legacy saves do not seed it.
    if (entry)
        acceptAchievementSources(
            state,
            tables,
            now,
            deadlines,
            entry === 'tracked' ? new Set() : entryAchievementSources,
        )
    return buildSnapshot(tables, state, selection)
}

// Only audited writers participate in the combat fast path. Unknown sources,
// time windows and mixed conditions keep their ordinary observation.
// Shared skill and damage writers receive a ledger field, not a condition ID.
const progressSources = new Map([
    ['youyouHeavyHitProgress', 'youyou-heavy-hit'],
    ['starbornCopyProgress', 'starborn-copy'],
    ['petSignatureUseProgress', 'pet-signature-use'],
    ['heroSkillUseProgress', 'hero-skill-use'],
    ['characterSkillUseProgress', 'character-skill'],
    ['cathbelleReleaseProgress', 'cathbelle-release'],
    ['peipeiReleaseProgress', 'peipei-release'],
    ['morwynConsumeProgress', 'morwyn-consume'],
    ['faridahPursuitProgress', 'faridah-pursuit'],
    ['mittySpawnProgress', 'mitty-spawn'],
    ['characterSummonDamageProgress', 'character-summon-damage'],
    ['lumiDamageProgress', 'lumi-damage'],
    ['xiangziSummonDamageProgress', 'xiangzi-summon-damage'],
    ['characterHealProgress', 'character-heal'],
    ['teraraHealProgress', 'terara-heal'],
    ['nonoBreakProgress', 'nono-break'],
    ['abbyBreakProgress', 'abby-break'],
    ['bossRageProgress', 'boss-rage'],
    ['lilyGuardProgress', 'lily-guard'],
    ['mapleSecondStageProgress', 'maple-second-stage'],
    ['metsaPickupProgress', 'metsa-pickup'],
    ['pengpengHitProgress', 'pengpeng-hit'],
    ['rubyConsumeProgress', 'ruby-consume'],
    ['xiaoyuBuffProgress', 'xiaoyu-buff'],
])
const notifiedSources = new Set([
    'friend-acquisition',
    'chat-behavior',
    'chat-special-meme',
    'pet-labor',
    'pet-area',
    'state-counter',
    'ornaments',
    'login-days',
    'tool-collection',
    'farm-harvest',
    'home-orders',
    'capture-family',
    'capture-probability',
    'jiyi-achievement',
    'pet-state',
    'reclaimed-fields',
    'dorm',
    'forge',
    'world-material-collection',
    'home-currency',
    'wild-eggs',
    'pet-puzzles',
    'capture-specific',
    'hero-count',
    'hero-favor',
    'hero-rank',
    'shared-counter',
    'pet-starsoul',
    'completed-task-node',
    'ui-event',
    'building-placement',
    'home-monument',
    'world-collection-restore',
    'all-world-points',
    'astraxiom-level',
    'snapshot:12040',
    'pet-gene',
    'max-price-sale',
    'first-shop-purchase',
    'home-shop-unit-price',
    'home-precise-station',
    'canteen-food',
    'home-empty-work',
    'first-scene-visit',
    'pet-puzzle-elements',
    'saved-eyes',
    'manual-food',
    'potential-training',
    'starter-formation',
    'capture-card-event',
    'birthday-mail',
    ...progressSources.values(),
    'pet-signature-use',
    'mount-no-food',
    'weekly-clears',
    'material-clears',
    'crisis',
    'entrust-stars',
    'npc-roster',
    'npc-first-element',
    'npc-end-alive',
    'npc-fast-kill',
    'npc-single-kibo-kill',
    'npc-weather',
    'duel-victories',
    'special-miss',
    'player-damage-total',
    'player-damage-peak',
    'hero-defeat',
    'wild-defeat',
    'pet-defeat',
    'world-boss',
    'capture-talent',
    'playable-completion',
    'scene-playables',
    'playable-star',
    'production',
    'production-category',
    'cooking-variety',
    'enemy-break',
    'boss-break-kill',
    'boss-low-hp',
    'hero-skill-kill',
    'overlimit-damage',
    'parry-success',
    'player-combo',
    'pet-signature-window',
    'pet-combat-species',
    'completed-task',
    'reading',
    'level',
    'card-stock',
    'cultivation',
    'cult-rank',
    'shop-clear',
    'abyss-level-stars',
])
// The same roster and home revisions drive the existing wire observers.
// Expand once per source so overlapping conditions still run in catalogue order.
const affected = new Map([
    [
        'pet-roster',
        [
            'pet-labor',
            'pet-state',
            'snapshot:12040',
            'pet-gene',
            'pet-starsoul',
            'starter-formation',
            'home-precise-station',
            'shared-counter',
        ],
    ],
    ['hero-roster', ['hero-count', 'hero-rank', 'hero-favor', 'shared-counter', 'starter-formation', 'pet-state']],
    [
        'home-state',
        [
            'building-placement',
            'home-monument',
            'world-collection-restore',
            'home-precise-station',
            'home-empty-work',
            'state-counter',
            'canteen-food',
            'reclaimed-fields',
        ],
    ],
    ['completed-task', ['completed-task', 'completed-task-node']],
])
function noticeSelection(model, dirty, ordinary = false) {
    if (!dirty || dirty.has('*')) return
    const field = ordinary ? 'ordinaryAlways' : 'always'
    if (!model[field]) {
        model[field] = new Set()
        for (const [key, ids] of model.bySource)
            if (!(ordinary ? ordinaryAchievementSources : notifiedSources).has(key))
                for (const id of ids) model[field].add(id)
    }
    if (!dirty.size) return model[field]
    const selected = new Set(model[field])
    for (const key of dirty)
        for (const source of affected.get(key) ?? [progressSources.get(key) ?? key])
            for (const id of model.bySource.get(source) ?? []) selected.add(id)
    return selected
}

export function notifyAchievements(c, selection = [], combatNotice = false, newlyFinished = []) {
    const ordinary = hasAchievementWriteTracking(c.state)
    checkAchievementWrites(c.state)
    const incremental = combatNotice || ordinary
    const deadlines = incremental ? new Map() : undefined
    const rows = incremental
        ? noticeSelection(
              achievementCatalogue(c.tables),
              pendingAchievementSources(c.state, c.tables, c.now, deadlines, ordinary),
              ordinary,
          )
        : undefined
    if (ordinary && rows?.size === 0 && selection.length === 0 && newlyFinished.length === 0) {
        ensure(Number.isFinite(c.now) && c.now > 0, 'Invalid achievement clock', ErrorCode.GameConfig)
        checkedLedger(readDraftField(c.state, 'achievements'))
        acceptAchievementSources(c.state, c.tables, c.now, deadlines)
        return false
    }
    const observe = () => observeAchievements(c.tables, c.state, c.now, rows, deadlines, newlyFinished)
    const ids = trackedRows(readDraftField(c.state, 'achievements')?.entries)
        ? observeRows(c.state, 'achievements', 'entries', observe)
        : observe()
    const changed = new Set([...selection, ...ids, ...newlyFinished])
    if (changed.size) publishAchievementChanges(c, [...changed], newlyFinished)
    if (incremental) acceptAchievementSources(c.state, c.tables, c.now, deadlines)
    return changed.size > 0
}

export function notifyWorldBossAchievements(c) {
    notifyConditionAchievements(c, 'world-boss')
}

export function notifyAchievementSelection(c, selection) {
    if (!selection?.size) return
    // A deferred combat draft borrows the ledger. Own it only when this
    // source actually changed, then use the same generic observer and wire.
    const newlyFinished = []
    const changed = observeRows(c.state, 'achievements', 'entries', () =>
        observeAchievements(c.tables, c.state, c.now, selection, c.achievementDeadlines, newlyFinished),
    )
    if (changed.length) {
        if (c.projectAchievementChanges) c.projectAchievementChanges(changed, newlyFinished)
        else publishAchievementChanges(c, changed, newlyFinished)
    }
    return changed
}
export function publishSelectedAchievements(c, changed, newlyFinished) {
    publishAchievementChanges(c, changed, newlyFinished)
}
export function notifyConditionAchievements(c, sourceKey) {
    return notifyAchievementSelection(c, achievementCatalogue(c.tables).bySource.get(sourceKey))
}

export function notifyCultRankAchievements(c) {
    notifyConditionAchievements(c, 'cult-rank')
}

export function notifyEnemyBreakAchievements(c) {
    notifyConditionAchievements(c, 'enemy-break')
}

export function notifyCrisisAchievements(c) {
    notifyConditionAchievements(c, 'crisis')
}

export function notifyNpcRosterAchievements(c) {
    notifyConditionAchievements(c, 'npc-roster')
}

export function notifyNpcWeatherAchievements(c) {
    notifyConditionAchievements(c, 'npc-weather')
}

export function achievementPoints(tables, state) {
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state)
    let points = 0
    for (const [id, saved] of Object.entries(readDraftField(ledger, 'entries'))) {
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
