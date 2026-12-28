import { loginDayNumber } from './login-day-progress.js'
import policy from '../configs/achievement-capture-progress.json' with { type: 'json' }
import { currentFinishEvaluator } from './finish-condition-service.js'

// A 9900 count is evidence for this achievement only. No gameplay history,
// event receipts, skill IDs, weekly rewards or cross-activity credit follow
// from it. Only sources that count new events can carry a difference.
const cumulative = new Set([
    'special-miss',
    'pet-signature-use',
    'overlimit-damage',
    'world-material-collection',
    'enemy-break',
    'pet-puzzles',
    'pet-puzzle-elements',
    'tool-collection',
    'hero-skill-use',
    'character-summon-damage',
    'player-damage-total',
    'weekly-clears',
    'home-currency',
    'boss-break-kill',
    'lumi-damage',
    'duel-victories',
    'reclaimed-fields',
    'parry-success',
    'hero-skill-kill',
    'xiaoyu-buff',
    'terara-heal',
    'wild-eggs',
    'capture-probability',
    'character-heal',
    'maple-second-stage',
])

function mode(leaf) {
    if (cumulative.has(leaf.sourceKey)) return 'add'
    if (leaf.sourceKey === 'login-days') return policy.login
    if (leaf.sourceKey === 'capture-family' && leaf.tokens[1] > 0) return 'add'
    if (leaf.sourceKey === 'pet-combat-species' || leaf.sourceKey === 'capture-family') return policy.unknownSpecies
}

// Run once, after the independently imported sources (e.g. handbook
// signature counts and weekly records) are in place. Never sum overlapping
// tiers or seed a second import from locally accumulated progress.
export function restoreCapturedProgress(tables, state, now, model, records) {
    const entries = state.achievements?.entries
    if (!entries) return
    const evaluate = currentFinishEvaluator({ tables, state, now }, 'achievement')
    for (const record of records) {
        const id = record.id,
            rule = model.rules.get(id)
        if (
            !rule?.supported ||
            record.achievement_id !== id ||
            Number(record.finish_time) !== 0 ||
            record.is_reward ||
            entries[id]?.finishTime ||
            entries[id]?.capture
        )
            continue
        const program = rule.conditionProgram,
            amounts = record.count
        if (
            !Array.isArray(amounts) ||
            amounts.length !== program.leaves.length ||
            !amounts.some(Boolean) ||
            !program.leaves.every((leaf) => mode(leaf) && mode(leaf) === mode(program.leaves[0]))
        )
            continue
        const everyOne = program.projection === 'all-one-vector'
        if (!everyOne && program.ast.type !== 'leaf' && program.projection !== 'any-count-vector') continue
        if (!amounts.every((n, i) => Number.isSafeInteger(n) && n >= 0 && n <= program.leaves[i].target)) continue
        const value = everyOne ? amounts.reduce((sum, n) => sum + n, 0) : Math.max(...amounts)
        if (value >= program.target) continue
        const local = evaluate(program)
        if (local.complete !== false || !local.values.every(Number.isSafeInteger)) continue
        const kind = mode(program.leaves[0])
        const offsets = kind === 'add' ? amounts.map((n, i) => Math.max(0, n - local.values[i])) : amounts.slice()
        if (!offsets.some(Boolean)) continue
        entries[id] = {
            value,
            finishTime: 0,
            claimed: false,
            ...(amounts.length > 1 && { leafCounts: amounts.slice() }),
            capture: Object.freeze({
                condition: model.byId.get(id).finishCondition,
                kind,
                offsets: Object.freeze(offsets),
                ...(kind === 'continue-login' && { day: loginDayNumber(tables, now) }),
            }),
        }
    }
}

// Keep cached source reads shared and adjust only the current card's copy.
// If the expression changes, never apply an old count to a new objective.
export function captureAdjustment(row, program, saved, state) {
    const capture = saved.capture
    if (
        capture.condition !== row.finishCondition ||
        !Array.isArray(capture.offsets) ||
        capture.offsets.length !== program.leaves.length ||
        !program.leaves.every(
            (leaf, i) =>
                capture.kind &&
                mode(leaf) === capture.kind &&
                Number.isSafeInteger(capture.offsets[i]) &&
                capture.offsets[i] >= 0 &&
                capture.offsets[i] <= leaf.target,
        )
    )
        return
    if (capture.kind === 'minimum') return (_, n) => (n == null ? n : Math.max(n, capture.offsets[0]))
    if (capture.kind === 'continue-login' && Number.isSafeInteger(capture.day)) {
        const local = state.loginDayProgress
        // Only the first locally consecutive run can extend the imported
        // streak. A gap preserves the record but starts a new local streak.
        const overlap = local?.firstDay <= capture.day ? 1 : 0
        const prior = capture.offsets[0]
        return (leaf, n) => {
            if (n == null) return n
            if (leaf.tokens[0] === 15048 && local && local.totalDays !== local.streakDays)
                return Math.max(saved.value, n)
            return Math.min(leaf.target, Math.max(prior, prior + n - overlap))
        }
    }
    if (capture.kind === 'add')
        return (leaf, n) => (n == null ? n : Math.min(leaf.target, n + capture.offsets[program.leaves.indexOf(leaf)]))
}
