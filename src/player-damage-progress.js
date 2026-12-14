import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/player-damage-progress-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'

const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    initial = Object.freeze({ version: 1, total: '0', revision: 0, noticeRevision: 0 }),
    milestones = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[player-damage-progress] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-statistic' }),
        )
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.condition === 13088 &&
        policy.selector === 0 &&
        policy.amount === 'accepted-effective-hostile-hp-loss' &&
        policy.attribution === 'existing-player-damage-source-owner-chain' &&
        policy.batch === 'once-per-accepted-battle-report' &&
        policy.publication === 'current-achievement-threshold-crossings-and-normal-snapshots' &&
        policy.durability === 'milestones-immediate-otherwise-existing-deferred-combat-checkpoint' &&
        policy.history === 'new-accepted-damage-only'
    )
}
function progress(state) {
    const root = state.playerDamageProgress
    if (root === undefined) return initial
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        typeof root.total !== 'string' ||
        root.total.length > 20 ||
        !/^(0|[1-9]\d*)$/.test(root.total) ||
        BigInt(root.total) > maximum ||
        !safe(root.revision) ||
        !safe(root.noticeRevision) ||
        root.noticeRevision > root.revision
    ) {
        diagnose('invalid-committed-total')
        return null
    }
    return root
}
export function playerDamageProgressRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13088 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 13088)?.name === 'DamageAll'
    )
}
export function playerDamageProgressValue(tables, state, tokens) {
    if (!playerDamageProgressRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    const n = BigInt(root.total)
    return Number(n > 0xffffffffn ? 0xffffffffn : n)
}
function thresholds(tables) {
    if (!milestones.has(tables)) {
        const values = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (playerDamageProgressRule(tables, tokens)) values.add(BigInt(tokens[2]))
        milestones.set(tables, [...values])
    }
    return milestones.get(tables)
}
// The caller aggregates effective HP loss only after the ordinary report has
// passed actor/life/receipt checks. This writer does not reapply damage, take
// raw client totals, or persist/notify for each hit.
export function recordPlayerDamageReport(c, amount) {
    if (!enabled() || c.state.sharedTeamRun || c.state.combat?.npcDuel || typeof amount !== 'bigint' || amount <= 0n)
        return false
    const saved = progress(c.state)
    if (!saved || saved.revision === Number.MAX_SAFE_INTEGER) return false
    const before = BigInt(saved.total),
        next = before + amount > maximum ? maximum : before + amount
    if (next === before) return false
    let notify = false
    try {
        notify = thresholds(c.tables).some((target) => before < target && next >= target)
    } catch {
        diagnose('current-achievement-targets-unavailable')
    }
    markAchievementSource(c.state, 'player-damage-total')
    c.state.playerDamageProgress = {
        ...saved,
        version: 1,
        total: String(next),
        revision: saved.revision + 1,
        noticeRevision: saved.noticeRevision + Number(notify),
        last: { map_id: c.state.world.map_id, amount: String(next - before), time: c.now },
    }
    return true
}
