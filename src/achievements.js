import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from './finish-condition-service.js'

const catalogues = new WeakMap()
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
        if (!rule.supported) continue
        for (const leaf of rule.conditionProgram.leaves) {
            if (!bySource.has(leaf.sourceKey)) bySource.set(leaf.sourceKey, new Set())
            bySource.get(leaf.sourceKey).add(id)
        }
    }
    const model = { rows, byId, groups, rules, bySource }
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

function observedValue(tables, model, row, state, facts, now) {
    const rule = model.rules.get(row.id)
    if (!rule.supported) return { complete: null, value: null, counts: null }
    return evaluateCurrentFinishCondition(rule.conditionProgram, { tables, state, now, facts })
}

export function observeAchievements(tables, state, now, selection) {
    ensure(Number.isFinite(now) && now > 0, 'Invalid achievement clock', ErrorCode.GameConfig)
    const model = achievementCatalogue(tables),
        ledger = achievementLedger(state),
        changed = []
    const facts = new Map()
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
        const reclamationRule = rule.sourceKey === 'reclaimed-fields' && rule.supported
        const puzzleRule = rule.tokens?.[0] === 12048 && rule.supported
        const homeCurrencyRule = rule.tokens?.[0] === 12029 && rule.supported
        const pointRule = [15029, 16038].includes(rule.tokens?.[0]) && rule.supported
        const playableStar = rule.tokens?.[0] === 15030 && rule.supported
        const scenePlayables = rule.tokens?.[0] === 15031 && rule.supported
        const maximumPriceSale = rule.sourceKey === 'max-price-sale' && rule.supported
        const homeShopPrice = rule.sourceKey === 'home-shop-unit-price' && rule.supported
        const collectionRestore = rule.sourceKey === 'world-collection-restore' && rule.supported
        const toolCollection = rule.sourceKey === 'tool-collection' && rule.supported
        const authoritative =
            rule.sourceKey === 'birthday-mail' ||
            rule.sourceKey === 'weekly-clears' ||
            rule.sourceKey === 'duel-victories' ||
            rule.sourceKey === 'capture-specific' ||
            rule.sourceKey === 'hero-skill-use' ||
            rule.sourceKey === 'hero-skill-kill' ||
            rule.sourceKey === 'boss-break-kill' ||
            rule.sourceKey === 'pet-combat-species' ||
            rule.sourceKey === 'npc-end-alive' ||
            rule.sourceKey === 'npc-single-kibo-kill' ||
            rule.sourceKey === 'overlimit-damage' ||
            rule.sourceKey === 'home-precise-station' ||
            rule.sourceKey === 'npc-first-element' ||
            rule.sourceKey === 'player-damage-total' ||
            rule.sourceKey === 'pet-signature-window' ||
            rule.sourceKey === 'player-combo' ||
            rule.sourceKey === 'player-damage-peak' ||
            rule.sourceKey === 'parry-success' ||
            rule.sourceKey === 'pet-signature-use' ||
            rule.sourceKey === 'pet-defeat' ||
            rule.sourceKey === 'pet-puzzle-elements' ||
            rule.sourceKey === 'world-material-collection' ||
            (rule.supported &&
                [
                    13008, 13086, 13089, 15040, 15013, 16042, 16014, 15092, 15081, 15039, 15041, 13093, 15043, 16020,
                    16021,
                ].includes(rule.tokens?.[0])) ||
            (rule.supported && rule.sourceKey === 'dorm') ||
            (rule.supported && rule.sourceKey === 'ui-event') ||
            (rule.supported && rule.sourceKey === 'crisis') ||
            (rule.supported && rule.sourceKey === 'potential-training') ||
            (rule.supported && rule.sourceKey === 'capture-card-event') ||
            (rule.supported && rule.tokens?.[0] === 15090) ||
            (rule.supported && rule.sourceKey === 'npc-roster') ||
            (rule.supported && rule.sourceKey === 'npc-weather') ||
            (rule.supported && rule.sourceKey === 'starter-formation') ||
            !!rule.shopPurchaseAlternative ||
            !!rule.shopClearAlternative ||
            !!rule.cultivation ||
            (rule.supported && rule.conditionProgram.ast.type !== 'leaf') ||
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
            ([12275, 13005, 13036, 15033, 15034, 16018, 15044, 15026].includes(rule.tokens?.[0]) && rule.supported)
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
            rule.sourceKey === 'birthday-mail' ||
            rule.sourceKey === 'weekly-clears' ||
            rule.sourceKey === 'duel-victories' ||
            rule.sourceKey === 'capture-specific' ||
            rule.sourceKey === 'hero-skill-use' ||
            rule.sourceKey === 'hero-skill-kill' ||
            rule.sourceKey === 'boss-break-kill' ||
            rule.sourceKey === 'pet-combat-species' ||
            rule.sourceKey === 'npc-end-alive' ||
            rule.sourceKey === 'npc-single-kibo-kill' ||
            rule.sourceKey === 'overlimit-damage' ||
            rule.sourceKey === 'home-precise-station' ||
            rule.sourceKey === 'npc-first-element' ||
            rule.sourceKey === 'player-damage-total' ||
            rule.sourceKey === 'pet-signature-window' ||
            rule.sourceKey === 'player-combo' ||
            rule.sourceKey === 'player-damage-peak' ||
            rule.sourceKey === 'parry-success' ||
            rule.sourceKey === 'pet-signature-use' ||
            rule.sourceKey === 'pet-defeat' ||
            rule.sourceKey === 'pet-puzzle-elements' ||
            rule.sourceKey === 'world-material-collection' ||
            (rule.supported && rule.sourceKey === 'dorm') ||
            (rule.supported && rule.sourceKey === 'ui-event') ||
            (rule.supported && rule.sourceKey === 'crisis') ||
            (rule.supported && rule.sourceKey === 'potential-training') ||
            (rule.supported && rule.sourceKey === 'capture-card-event') ||
            (rule.supported && rule.tokens?.[0] === 15090) ||
            (rule.supported && rule.sourceKey === 'npc-roster') ||
            (rule.supported && rule.sourceKey === 'npc-weather') ||
            (rule.supported && rule.sourceKey === 'starter-formation') ||
            rule.shopPurchaseAlternative ||
            rule.shopClearAlternative ||
            rule.cultivation ||
            rule.readingScalar ||
            (rule.supported && rule.conditionProgram.ast.type !== 'leaf') ||
            rule.bossScalar ||
            rule.bossCompound ||
            rule.playableCompound ||
            (rule.supported &&
                [
                    12275, 13008, 13086, 13089, 15033, 15034, 16018, 15044, 15026, 15040, 15013, 16042, 16014, 15092,
                    16021,
                ].includes(rule.tokens?.[0]))
        )
            ensure(
                (!saved?.claimed || saved.finishTime > 0) && (!saved?.finishTime || saved.value === row.param),
                'Verified achievement has no complete terminal receipt',
                ErrorCode.GameConfig,
            )
        const conjunction = rule.conditionProgram?.projection === 'all-one-vector' ? rule.conditionProgram : null
        if (conjunction) {
            if (saved?.leafCounts !== undefined)
                ensure(
                    Array.isArray(saved.leafCounts) &&
                        saved.leafCounts.length === conjunction.leaves.length &&
                        saved.leafCounts.every((n) => n === 0 || n === 1),
                    'Invalid verified achievement leaf progress shape',
                    ErrorCode.GameConfig,
                )
            const evaluated = observedValue(tables, model, row, state, facts, now)
            const leafCounts = evaluated.counts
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
                complete = evaluated.complete === true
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
        const evaluated = observedValue(tables, model, row, state, facts, now)
        const raw = evaluated.value
        if (raw === null) continue
        ensure(Number.isSafeInteger(raw) && raw >= 0, 'Invalid achievement progress', ErrorCode.GameConfig)
        const value = authoritative ? Math.min(row.param, raw) : Math.max(saved?.value ?? 0, Math.min(row.param, raw))
        if ((!value && !saved) || (value === saved?.value && evaluated.complete !== true)) continue
        ledger.entries[row.id] = {
            value,
            finishTime: evaluated.complete === true ? Math.floor(now) : 0,
            claimed: false,
        }
        changed.push(row.id)
    }
    return changed
}

function wireAchievement(model, ledger, id) {
    const saved = ledger.entries[id]
    const rule = model.rules.get(id)
    const conjunction = rule.conditionProgram?.projection === 'all-one-vector' ? rule.conditionProgram : null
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

export function notifyConditionAchievements(c, sourceKey) {
    const selection = achievementCatalogue(c.tables).bySource.get(sourceKey)
    if (!selection?.size) return
    // A deferred combat draft borrows the ledger. Own it only when this
    // source actually changed, then use the same generic observer and wire.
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
