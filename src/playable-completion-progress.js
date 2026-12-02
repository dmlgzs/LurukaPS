import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const warned = new WeakMap()
const starModels = new WeakMap()
function starThresholds(row) {
    const parts = String(row?.playScore ?? '')
        .split('|')
        .slice(0, 3)
    if (parts.length !== 3 || !parts.every((p) => /^(0|[1-9]\d*)$/.test(p))) return null
    const values = parts.map(Number)
    return values.every(uint) && values[0] < values[1] && values[1] < values[2] ? values : null
}
function validStarResult(row) {
    const value = row.star_result
    return (
        value === undefined ||
        (value &&
            uint(value.score) &&
            positive(value.time) &&
            Array.isArray(value.thresholds) &&
            value.thresholds.length === 3 &&
            value.thresholds.every(uint) &&
            value.thresholds[0] < value.thresholds[1] &&
            value.thresholds[1] < value.thresholds[2] &&
            value.stars === value.thresholds.filter((threshold) => value.score >= threshold).length)
    )
}
export function playableCompletionRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens.every(uint) &&
        tokens[0] === 13060 &&
        tokens[1] === 0 &&
        positive(tokens[2]) &&
        tokens[3] === 1 &&
        tables.find('common_condition', 13060)?.name === 'CompleteGameplayInCertainArea' &&
        !!tables.find('playable_type', tokens[2])
    )
}
export function playableCompletionRevision(state) {
    const revision = state.playableCompletionProgress?.revision ?? 0
    ensure(uint(revision), 'Malformed playable completion revision', ErrorCode.GameConfig)
    return revision
}
function progress(state) {
    const root = state.playableCompletionProgress
    if (root === undefined) return { version: 1, revision: 0, entries: {} }
    ensure(
        root &&
            typeof root === 'object' &&
            !Array.isArray(root) &&
            root.version === 1 &&
            uint(root.revision) &&
            root.entries &&
            typeof root.entries === 'object' &&
            !Array.isArray(root.entries) &&
            Object.entries(root.entries).every(
                ([key, row]) =>
                    row &&
                    [row.map_id, row.play_id, row.type, row.finished_at].every(positive) &&
                    key === `${row.map_id}:${row.play_id}` &&
                    validStarResult(row),
            ),
        'Malformed committed playable completion progress',
        ErrorCode.GameConfig,
    )
    return root
}
// Only a newly accepted PlayableFinish with completed steps produces a fact.
// Old mutable finish caches can contain skips and are deleted on replay;
// neither they nor a score reward claim can backfill this permanent source.
export function recordPlayableCompletion(tables, state, row, finish) {
    // Current story/helper playables legitimately have type 0. An unknown
    // positive classification cannot satisfy a type goal, but this optional
    // statistic must not prevent the original playable from completing.
    if (!positive(row?.type) || !tables.find('playable_type', row.type)) {
        if (positive(row?.type)) {
            if (!warned.has(tables)) warned.set(tables, new Set())
            if (!warned.get(tables).has(row.type)) {
                warned.get(tables).add(row.type)
                console.warn('[playable-completion] ' + JSON.stringify({ event: 'unclassified-type', type: row.type }))
            }
        }
        return false
    }
    ensure(
        positive(row?.id) &&
            positive(row.type) &&
            tables.find('playable_type', row.type) &&
            finish?.play_id === row.id &&
            finish.map_id === state.world.map_id &&
            positive(finish.map_id) &&
            positive(finish.finished_at) &&
            uint(finish.score),
        'Invalid accepted playable completion source',
        ErrorCode.GameConfig,
    )
    const old = progress(state),
        key = `${finish.map_id}:${row.id}`,
        previous = old.entries[key],
        thresholds = starThresholds(row),
        starResult = thresholds && {
            stars: thresholds.filter((threshold) => finish.score >= threshold).length,
            score: finish.score,
            thresholds,
            time: finish.finished_at,
        }
    // Preserve the source's original type rather than reclassifying old facts
    // when a future table reuses an identity. Unknown star history stays absent.
    if (
        previous &&
        (previous.type !== row.type ||
            !starResult ||
            (previous.star_result && previous.star_result.stars >= starResult.stars))
    )
        return false
    ensure(old.revision < 0xffffffff, 'Playable completion revision exhausted', ErrorCode.GameConfig)
    state.playableCompletionProgress = {
        version: 1,
        revision: old.revision + 1,
        entries: {
            ...old.entries,
            [key]: {
                ...(previous ?? {
                    map_id: finish.map_id,
                    play_id: row.id,
                    type: row.type,
                    finished_at: finish.finished_at,
                }),
                ...(starResult ? { star_result: starResult } : {}),
            },
        },
    }
    return true
}
export function playableCompletionValue(tables, state, tokens, facts = new Map()) {
    if (!playableCompletionRule(tables, tokens)) return null
    const key = 'committed-playable-completion-types'
    if (!facts.has(key)) facts.set(key, new Set(Object.values(progress(state).entries).map((r) => r.type)))
    return Number(facts.get(key).has(tokens[2]))
}
export function playableStarRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 3 ||
        !tokens.every(positive) ||
        tokens[0] !== 15030 ||
        tokens[2] > 3 ||
        tables.find('common_condition', 15030)?.name !== 'BigWorldPlayAbleStar'
    )
        return false
    if (!starModels.has(tables))
        starModels.set(
            tables,
            new Set(
                tables
                    .get('playable')
                    .filter((r) => tables.find('playable_type', r.type) && starThresholds(r))
                    .map((r) => r.type),
            ),
        )
    return starModels.get(tables).has(tokens[1])
}
export function playableStarValue(tables, state, tokens, facts = new Map()) {
    if (!playableStarRule(tables, tokens)) return null
    const key = 'committed-playable-best-stars'
    if (!facts.has(key)) {
        const best = new Map()
        for (const row of Object.values(progress(state).entries))
            if (row.star_result) best.set(row.type, Math.max(best.get(row.type) ?? 0, row.star_result.stars))
        facts.set(key, best)
    }
    return facts.get(key).get(tokens[1]) ?? 0
}
export function compilePlayableCompletionConjunction(tables, ast, param) {
    if (ast?.type !== 'and' || !uint(param) || param < 2 || param > 32) return null
    const pending = [ast],
        leaves = []
    let nodes = 0
    while (pending.length) {
        const node = pending.pop()
        if (++nodes > 63) return null
        if (node?.type === 'and') pending.push(node.right, node.left)
        else if (node?.type === 'leaf' && playableCompletionRule(tables, node.tokens)) leaves.push(node.tokens)
        else return null
    }
    if (leaves.length !== param || new Set(leaves.map((p) => p[2])).size !== leaves.length) return null
    return { leaves }
}
export function playableCompletionConjunctionCounts(tables, state, rule, facts = new Map()) {
    return rule.leaves.map((tokens) => playableCompletionValue(tables, state, tokens, facts))
}
