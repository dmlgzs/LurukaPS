// LOCAL interpretation of current12240/KiboGene: one successful explicit
// pending-proposal choice, accepted or retained. Generation/automatic append
// without such a choice is not a user choice. Official backend matching and
// public mutation release remain separate TODOs; no registration is enabled.
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set(),
    empty = Object.freeze({ version: 1, count: 0, revision: 0 })
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(
        '[mutation-choice-progress] ' + JSON.stringify({ reason, action: 'preserve-statistics-continue-valid-choice' }),
    )
}
function progress(state) {
    const saved = state.mutationChoiceProgress
    if (saved === undefined) return empty
    if (!object(saved) || saved.version !== 1 || !uint(saved.count) || !uint(saved.revision)) {
        diagnose('unproven-choice-statistics')
        return null
    }
    return saved
}
export function mutationChoiceRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 12240 &&
        uint(tokens[1]) &&
        tokens[1] > 0 &&
        tables.find('common_condition', 12240)?.name === 'KiboGene'
    )
}
export function mutationChoiceValue(state) {
    return progress(state)?.count ?? null
}
export function mutationChoiceRevision(state) {
    return progress(state)?.revision ?? 0
}
// Only a fresh resolution written by confirmMutation reaches this adapter.
// The receipt itself owns deduplication, so two pets resolved out of generation
// order remain independent; no global high-water shortcut drops old proposals.
export function recordMutationChoice(state, resolution) {
    if (
        !object(resolution) ||
        resolution.version !== 1 ||
        !['accepted', 'retained'].includes(resolution.kind) ||
        typeof resolution.choice !== 'boolean' ||
        resolution.choice !== (resolution.kind === 'accepted') ||
        typeof resolution.generation !== 'string' ||
        !/^[1-9]\d{0,19}$/.test(resolution.generation) ||
        BigInt(resolution.generation) > 0xffffffffffffffffn ||
        Object.hasOwn(resolution, 'choice_progress_v1')
    )
        return false
    const old = progress(state)
    if (!old) {
        resolution.choice_progress_v1 = 'skipped-unverifiable-statistics'
        return false
    }
    state.mutationChoiceProgress = {
        ...old,
        version: 1,
        count: Math.min(0xffffffff, old.count + 1),
        revision: (old.revision + 1) >>> 0,
    }
    resolution.choice_progress_v1 = 'counted'
    return true
}
