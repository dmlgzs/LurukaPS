import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/capture-probability-progress-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { catchRollPercent } from './pet-catch-roll.js'

const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[capture-probability-progress] ' +
                JSON.stringify({ reason, action: 'preserve-catch-skip-unproven-statistic' }),
        )
    } catch {}
}
const enabled = () =>
    policy.version === 1 &&
    policy.origin === 'LOCAL' &&
    policy.enabled === true &&
    policy.condition === 15036 &&
    policy.source === 'new-settled-card-probability-and-outcome' &&
    policy.unit === 'integer-basis-points' &&
    policy.comparison === '1-strict-greater-2-strict-less' &&
    policy.result === '1-success-2-failure' &&
    policy.historyBackfill === false
export function captureProbabilityRule(tables, tokens) {
    const condition = tables.find('common_condition', 15036)
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 5 &&
        tokens.every(uint) &&
        tokens[0] === 15036 &&
        [1, 2].includes(tokens[1]) &&
        tokens[2] <= 100 &&
        [1, 2].includes(tokens[3]) &&
        tokens[4] > 0 &&
        condition?.name === 'HighorLowCatch' &&
        condition.type === 0
    )
}
const key = (tokens) => `${tokens[1]}:${tokens[2]}:${tokens[3]}`
function selectors(tables) {
    if (models.has(tables)) return models.get(tables)
    const selected = new Map()
    try {
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (captureProbabilityRule(tables, leaf))
                    selected.set(key(leaf), { comparison: leaf[1], threshold: leaf[2] * 100, result: leaf[3] })
    } catch {
        diagnose('current-targets-unavailable')
        models.set(tables, null)
        return null
    }
    models.set(tables, selected)
    return selected
}
function progress(state) {
    const ownerId = state.player?.basic_info?.id,
        saved = state.captureProbabilityProgress
    if (!uint(ownerId) || !ownerId) {
        diagnose('invalid-owner')
        return null
    }
    if (saved === undefined) return { version: 1, ownerId, revision: 0, counts: {} }
    if (
        !object(saved) ||
        saved.version !== 1 ||
        saved.ownerId !== ownerId ||
        !Number.isSafeInteger(saved.revision) ||
        saved.revision < 0 ||
        !object(saved.counts) ||
        !Object.entries(saved.counts).every(
            ([k, v]) =>
                /^[12]:(0|[1-9]\d?|100):[12]$/.test(k) &&
                typeof v === 'string' &&
                /^(0|[1-9]\d{0,19})$/.test(v) &&
                BigInt(v) <= maximum,
        )
    ) {
        diagnose('invalid-committed-progress')
        return null
    }
    return saved
}
export function captureProbabilityValue(tables, state, tokens, facts = new Map()) {
    if (!captureProbabilityRule(tables, tokens)) return null
    const cache = 'capture-probability-progress'
    if (!facts.has(cache)) facts.set(cache, progress(state))
    const saved = facts.get(cache)
    if (!saved) return null
    const value = BigInt(saved.counts[key(tokens)] ?? '0')
    return Number(value > 0xffffffffn ? 0xffffffffn : value)
}
export function captureProbabilityMatches(selector, probability, success) {
    return (
        object(selector) &&
        [1, 2].includes(selector.comparison) &&
        uint(selector.threshold) &&
        selector.threshold <= 10000 &&
        [1, 2].includes(selector.result) &&
        uint(probability) &&
        probability <= 10000 &&
        typeof success === 'boolean' &&
        selector.result === (success ? 1 : 2) &&
        (selector.comparison === 1 ? probability > selector.threshold : probability < selector.threshold)
    )
}

// Invoked only in the new result branch after the accepted card is terminal.
// The per-card marker is an idempotency fact, not an extra list or login scan.
export function recordCaptureProbability(c, cardKey) {
    if (!enabled() || c.sharedBattle || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const card = c.state.petCatchCards?.[cardKey],
        result = card?.result
    if (card?.probability_recorded !== undefined) {
        if (card.probability_recorded !== true) diagnose('invalid-recorded-marker')
        return false
    }
    if (
        !uint(cardKey) ||
        !cardKey ||
        !object(card) ||
        !object(result) ||
        !uint(result.probability) ||
        result.probability > 10000 ||
        typeof result.success !== 'boolean' ||
        (result.success ? card.state !== 'used' : card.state !== 'failed') ||
        typeof card.target_id !== 'string' ||
        !/^[1-9]\d{0,19}$/.test(card.target_id) ||
        BigInt(card.target_id) > maximum ||
        ![3n, 4n, 7n].includes(BigInt(card.target_id) >> 56n) ||
        !uint(card.item_id) ||
        !card.item_id ||
        (result.roll === undefined
            ? !(result.success && result.probability === 10000)
            : !Number.isSafeInteger(result.roll) ||
              result.roll < 0 ||
              result.roll > 10000 ||
              (result.roll === 10000 && result.probability !== 0) ||
              result.success !== result.roll < result.probability) ||
        result.randRate !== catchRollPercent(result.probability, result.roll)
    ) {
        diagnose('invalid-settled-card-source')
        return false
    }
    const model = selectors(c.tables)
    if (!model) return false
    const matches = [...model].filter(([, s]) => captureProbabilityMatches(s, result.probability, result.success))
    card.probability_recorded = true
    if (!matches.length) return false
    const saved = progress(c.state)
    if (!saved || saved.revision === Number.MAX_SAFE_INTEGER) return false
    const counts = { ...saved.counts }
    let changed = false
    for (const [k] of matches) {
        const n = BigInt(counts[k] ?? '0')
        if (n === maximum) {
            diagnose('counter-exhausted')
            continue
        }
        counts[k] = String(n + 1n)
        changed = true
    }
    if (!changed) return false
    markAchievementSource(c.state, 'capture-probability')
    c.state.captureProbabilityProgress = {
        ...saved,
        revision: saved.revision + 1,
        counts,
        last: {
            cardKey,
            target: card.target_id,
            itemId: card.item_id,
            probability: result.probability,
            success: result.success,
            mapId: c.state.world.map_id,
            time: c.now,
        },
    }
    return true
}
