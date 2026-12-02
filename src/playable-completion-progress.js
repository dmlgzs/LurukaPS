import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const warned = new WeakMap()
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
                    key === `${row.map_id}:${row.play_id}`,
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
            positive(finish.finished_at),
        'Invalid accepted playable completion source',
        ErrorCode.GameConfig,
    )
    const old = progress(state),
        key = `${finish.map_id}:${row.id}`
    if (old.entries[key]) return false
    ensure(old.revision < 0xffffffff, 'Playable completion revision exhausted', ErrorCode.GameConfig)
    state.playableCompletionProgress = {
        version: 1,
        revision: old.revision + 1,
        entries: {
            ...old.entries,
            [key]: { map_id: finish.map_id, play_id: row.id, type: row.type, finished_at: finish.finished_at },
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
