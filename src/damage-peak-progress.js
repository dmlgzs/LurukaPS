import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/damage-peak-progress-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    initial = Object.freeze({ version: 1, revision: 0, noticeRevision: 0, effectiveMaximum: 0, nativeMaximum: 0 }),
    milestones = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[damage-peak-progress] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-peak' }))
    } catch {}
}
function enabled() {
    return (
        policy?.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.condition === 13087 &&
        policy.eligibility === 'accepted-owned-hostile-hit-with-positive-hp-loss' &&
        policy.amount === 'negative-expected-delta-with-effective-hp-lower-bound' &&
        policy.aggregation === 'independent-native-and-effective-peaks' &&
        policy.history === 'new-accepted-hurt-only'
    )
}
function progress(state) {
    const root = state.playerDamagePeakProgress
    if (root === undefined) return initial
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        !safe(root.revision) ||
        !safe(root.noticeRevision) ||
        root.noticeRevision > root.revision ||
        !uint(root.effectiveMaximum) ||
        !uint(root.nativeMaximum) ||
        root.nativeMaximum > 0x80000000
    ) {
        diagnose('invalid-committed-peak')
        return null
    }
    return root
}
export function damagePeakRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[0] === 13087 &&
        tokens[1] > 0 &&
        tables.find('common_condition', 13087)?.name === 'DamageOnce'
    )
}
export function damagePeakValue(tables, state, tokens) {
    if (!damagePeakRule(tables, tokens)) return null
    const root = progress(state)
    return root ? Math.max(root.effectiveMaximum, root.nativeMaximum) : null
}
function thresholds(tables) {
    if (!milestones.has(tables)) {
        const values = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (damagePeakRule(tables, tokens)) values.add(tokens[1])
        milestones.set(tables, [...values])
    }
    return milestones.get(tables)
}
// The caller supplies independent maxima from qualified hurt rows in one
// successfully accepted report. Never add these two fields together, or
// substitute this peak for the distinct effective-HP lifetime sum.
export function recordDamagePeakReport(c, peaks) {
    if (
        !enabled() ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        c.state.combat?.map_id !== c.state.world.map_id ||
        !uint(peaks.effective) ||
        !uint(peaks.native) ||
        peaks.native > 0x80000000 ||
        (peaks.effective === 0 && peaks.native === 0)
    )
        return false
    const root = progress(c.state)
    if (!root || root.revision === Number.MAX_SAFE_INTEGER) return false
    const effective = Math.max(root.effectiveMaximum, peaks.effective),
        native = Math.max(root.nativeMaximum, peaks.native)
    if (effective === root.effectiveMaximum && native === root.nativeMaximum) return false
    const previous = Math.max(root.effectiveMaximum, root.nativeMaximum),
        next = Math.max(effective, native)
    let notify = false
    try {
        notify = thresholds(c.tables).some((target) => previous < target && next >= target)
    } catch {
        diagnose('current-peak-targets-unavailable')
    }
    markAchievementSource(c.state, 'player-damage-peak')
    c.state.playerDamagePeakProgress = {
        version: 1,
        revision: root.revision + 1,
        noticeRevision: root.noticeRevision + Number(notify),
        effectiveMaximum: effective,
        nativeMaximum: native,
        last_batch: { map_id: c.state.world.map_id, effective: peaks.effective, native: peaks.native, time: c.now },
    }
    return true
}
