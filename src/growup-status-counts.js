import { growupActiveEffects } from './growup-definition-index.js'

// Current shop descriptions explicitly start these counters at acquisition.
// cur_count is the wire value consumed by ScenarioEffect.GetEffectDisplayAmount.
export function advanceGrowupStatusCounts(tables, g, id, reason) {
    const kinds = { training: [57, 59], rest: [58, 60], wanted: [61, 62, 63], day: [64] }[reason] ?? []
    const changed = new Set()
    for (const { effect, status } of growupActiveEffects(tables, g, id)) {
        if (kinds.includes(effect.type) && !changed.has(status)) {
            status.cur_count = (status.cur_count ?? 0) + 1
            changed.add(status)
        }
    }
}

export function growupCountModifier(effect, status) {
    return Number(effect.param) * (status.cur_count ?? 0)
}
