import { compileFinishCondition, evaluateFinishCondition } from './finish-condition-engine.js'
import { compileRegisteredFinishSource, readRegisteredFinishSource } from './finish-condition-sources.js'
import { compileSnapshotFinishSource, readSnapshotFinishSource } from './finish-condition-snapshot-sources.js'
import { readingAchievementSources, hasAchievementWriteTracking } from './achievement-write-sources.js'

const caches = new WeakMap()
export function compileCurrentFinishCondition(tables, text, context) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    const key = JSON.stringify([context.scope, context.activityId, context.taskType, context.target, text])
    if (cache.has(key)) return cache.get(key)
    const ctx = { ...context, tables }
    const program = compileFinishCondition(text, {
        target: context.target,
        scope: context.scope,
        resolve: (tokens, { root }) =>
            compileRegisteredFinishSource(ctx, tokens, root) ??
            (context.scope === 'achievement' ? compileSnapshotFinishSource(tables, tokens) : null),
    })
    // Static configuration only. Never cache a player's state, counters,
    // ranking snapshot or a reset-window result alongside the program.
    if (program.supported)
        for (const leaf of program.leaves) leaf.readKey = JSON.stringify([leaf.sourceKey, leaf.tokens])
    cache.set(key, program)
    if (cache.size > 4096) cache.delete(cache.keys().next().value)
    return program
}
export function evaluateCurrentFinishCondition(program, context) {
    return currentFinishEvaluator(context, program.scope)(program)
}
// A single observation pass has a fixed player, clock and scope. The
// returned reader and all computed values live only for that pass.
export function currentFinishEvaluator(context, scope) {
    const ctx = { ...context, facts: context.facts ?? new Map(), scope }
    const tracked = hasAchievementWriteTracking(ctx.state)
    const sourceValue = (leaf) =>
        leaf.sourceKey.startsWith('snapshot:')
            ? readSnapshotFinishSource(ctx, leaf)
            : readRegisteredFinishSource(ctx, leaf)
    const prefix = JSON.stringify([
        'finish-source',
        ctx.state?.player?.basic_info?.id,
        ctx.scope,
        ctx.activityId,
        ctx.taskType,
        ctx.period?.key,
    ])
    const read = (leaf) => {
        const key = prefix + leaf.readKey
        if (!ctx.facts.has(key))
            ctx.facts.set(
                key,
                tracked ? readingAchievementSources(ctx.state, () => sourceValue(leaf)) : sourceValue(leaf),
            )
        return ctx.facts.get(key)
    }
    return (program) =>
        program.scope === scope
            ? evaluateFinishCondition(program, read)
            : evaluateCurrentFinishCondition(program, context)
}
